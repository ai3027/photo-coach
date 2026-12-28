package app.photocoach.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;
import android.speech.tts.TextToSpeech;
import android.view.Surface;
import java.util.Locale;
import android.util.Size;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import androidx.camera.core.Camera;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.resolutionselector.AspectRatioStrategy;
import androidx.camera.core.resolutionselector.ResolutionSelector;
import androidx.camera.extensions.ExtensionMode;
import androidx.camera.extensions.ExtensionsManager;
import androidx.camera.core.ImageCapture;
import androidx.camera.core.ImageCaptureException;
import androidx.camera.core.Preview;
import androidx.camera.core.ZoomState;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.view.PreviewView;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.common.util.concurrent.ListenableFuture;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;

/**
 * 原生相机层（CameraX）：预览、变焦、拍照都在原生做，WebView 透明叠在上面只负责 HUD。
 * 网页拿到的 getUserMedia 只是一路 1440p 视频流，放大后没像素；这里拍照走系统全像素静态图。
 *
 * JS 侧（public/nativecam.js）调用：
 *   start({facing}) / stop() / setZoom({ratio}) / setFacing({facing}) / setFit({cover}) / capture({crop, save, thumbWidth})
 */
@CapacitorPlugin(name = "NativeCamera")
public class NativeCameraPlugin extends Plugin {
    private static final String TAG = "NativeCamera";
    private static int previewViewId = 0; // 放在 WebView 下层的 PreviewView，attachPreview 时生成 id

    private final Executor exec = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());
    private ProcessCameraProvider provider;
    private Camera camera;
    private ImageCapture imageCapture;
    private int facing = CameraSelector.LENS_FACING_BACK;
    private boolean cover = false;
    private FrameAnalyzer analyzer = null;
    private String processing = "standard"; // standard / auto / hdr / night：厂商扩展有没有用上
    private ExtensionsManager extManager = null;
    private boolean useExtensions = false; // 厂商 AI/HDR/夜景：会带小米自己的偏红调色，默认关，用户在画幅按钮里选
    private LevelSensor level = null;
    private TextToSpeech tts = null;
    private boolean ttsReady = false;

    // ---------- 生命周期 ----------

    /** 在 WebView 底下插一层 PreviewView（Capacitor 自己的布局只有 WebView），并把 WebView 背景设透明 */
    static void attachPreview(android.app.Activity activity, android.webkit.WebView web) {
        if (web == null || !(web.getParent() instanceof ViewGroup)) {
            throw new IllegalStateException("WebView 或它的父容器不存在，没法插预览层");
        }
        ViewGroup parent = (ViewGroup) web.getParent();
        PreviewView pv = new PreviewView(activity);
        previewViewId = android.view.View.generateViewId();
        pv.setId(previewViewId);
        pv.setScaleType(PreviewView.ScaleType.FIT_CENTER);
        parent.addView(pv, 0, new ViewGroup.MarginLayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        web.setBackgroundColor(Color.TRANSPARENT);
        parent.setBackgroundColor(Color.BLACK); // 整幅模式下上下留的黑边
    }

    /** 上次闪退的堆栈（没有则返回空串），给页面显示用 */
    @PluginMethod
    public void lastCrash(PluginCall call) {
        JSObject r = new JSObject();
        r.put("text", CrashLog.read(getContext()));
        call.resolve(r);
    }

    @PluginMethod
    public void clearCrash(PluginCall call) {
        CrashLog.clear(getContext());
        call.resolve();
    }

    private PreviewView previewView() {
        return previewViewId == 0 ? null : getActivity().findViewById(previewViewId);
    }

    private boolean granted() {
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    // ---------- 插件方法 ----------

    @PluginMethod
    public void start(PluginCall call) {
        Boolean front = call.getBoolean("facing");
        if (front != null) facing = front ? CameraSelector.LENS_FACING_FRONT : CameraSelector.LENS_FACING_BACK;
        if (!granted()) {
            call.reject("PERMISSION");
            return;
        }
        main.post(() -> {
            try {
                PreviewView pv = previewView();
                if (pv == null) {
                    call.reject("预览层没有初始化");
                    return;
                }
                ListenableFuture<ProcessCameraProvider> fut = ProcessCameraProvider.getInstance(getContext());
                provider = fut.get();
                if (analyzer == null) analyzer = new FrameAnalyzer(getContext(), this::notifyListeners);
                analyzer.setFront(facing == CameraSelector.LENS_FACING_FRONT);
                if (level == null) {
                    level = new LevelSensor(getContext(), this::notifyListeners);
                    level.setDisplayRotation(getDisplayRotation());
                    level.start();
                }
                bind(pv);
                call.resolve(describe());
            } catch (Throwable e) {
                call.reject("相机启动失败：" + e);
            }
        });
    }

    @Override
    public void handleOnDestroy() {
        main.post(() -> {
            try {
                if (provider != null) provider.unbindAll();
            } catch (Throwable ignore) {
            }
            camera = null;
            imageCapture = null;
            if (analyzer != null) analyzer.close();
            if (level != null) level.stop();
            if (tts != null) {
                tts.stop();
                tts.shutdown();
                tts = null;
            }
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        main.post(() -> {
            try {
                if (provider != null) provider.unbindAll();
                camera = null;
                imageCapture = null;
                call.resolve();
            } catch (Throwable e) {
                call.reject("相机关闭失败：" + e);
            }
        });
    }

    @PluginMethod
    public void setZoom(PluginCall call) {
        Float ratio = call.getFloat("ratio");
        if (ratio == null) {
            call.reject("相机没就绪");
            return;
        }
        main.post(() -> {
            try {
                Camera current = camera;
                if (current == null) {
                    call.reject("相机没就绪");
                    return;
                }
                ZoomState z = current.getCameraInfo().getZoomState().getValue();
                float r = Math.max(z.getMinZoomRatio(), Math.min(z.getMaxZoomRatio(), ratio));
                current.getCameraControl().setZoomRatio(r);
                JSObject ret = new JSObject();
                ret.put("zoom", r);
                call.resolve(ret);
            } catch (Throwable e) {
                call.reject("变焦失败：" + e);
            }
        });
    }

    @PluginMethod
    public void setFacing(PluginCall call) {
        Boolean front = call.getBoolean("facing");
        if (front == null) {
            call.reject("缺少 facing");
            return;
        }
        facing = front ? CameraSelector.LENS_FACING_FRONT : CameraSelector.LENS_FACING_BACK;
        if (analyzer != null) analyzer.setFront(front);
        main.post(() -> {
            try {
                PreviewView pv = previewView();
                if (provider == null || pv == null) {
                    call.reject("相机没就绪");
                    return;
                }
                bind(pv);
                call.resolve(describe());
            } catch (Throwable e) {
                call.reject("切换镜头失败：" + e);
            }
        });
    }

    @SuppressWarnings("deprecation")
    private int getDisplayRotation() {
        try {
            return getActivity().getWindowManager().getDefaultDisplay().getRotation();
        } catch (Throwable e) {
            return Surface.ROTATION_0;
        }
    }

    /** 页面转屏后重新对齐水平仪的坐标轴 */
    @PluginMethod
    public void setDisplayRotation(PluginCall call) {
        Integer r = call.getInt("rotation");
        if (level != null && r != null) level.setDisplayRotation(r);
        call.resolve();
    }

    // ---------- 本地语音播报（系统 TTS，不联网） ----------

    private synchronized TextToSpeech tts() {
        if (tts != null) return tts;
        try {
            tts = new TextToSpeech(
                getContext(),
                status -> {
                    ttsReady = status == TextToSpeech.SUCCESS;
                    if (!ttsReady) {
                        JSObject ev = new JSObject();
                        ev.put("error", "系统语音引擎不可用（status=" + status + "）");
                        notifyListeners("tts", ev);
                    }
                }
            );
        } catch (Throwable e) {
            tts = null;
        }
        return tts;
    }

    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text", "");
        if (text.isEmpty()) {
            call.resolve();
            return;
        }
        TextToSpeech t = tts();
        if (t == null) {
            call.reject("系统没有语音合成引擎");
            return;
        }
        // 引擎可能还在初始化：等一小会儿
        long deadline = System.currentTimeMillis() + 3000;
        while (!ttsReady && System.currentTimeMillis() < deadline) {
            try {
                Thread.sleep(50);
            } catch (InterruptedException e) {
                break;
            }
        }
        if (!ttsReady) {
            call.reject("系统语音引擎没就绪");
            return;
        }
        try {
            Locale zh = Locale.SIMPLIFIED_CHINESE;
            if (t.isLanguageAvailable(zh) >= TextToSpeech.LANG_AVAILABLE) t.setLanguage(zh);
            t.speak(text, TextToSpeech.QUEUE_FLUSH, null, "photo-coach-" + System.currentTimeMillis());
            call.resolve();
        } catch (Throwable e) {
            call.reject("播报失败：" + e);
        }
    }

    @PluginMethod
    public void stopSpeak(PluginCall call) {
        if (tts != null) {
            try {
                tts.stop();
            } catch (Throwable ignore) {
            }
        }
        call.resolve();
    }

    /** 开/关厂商扩展（AI/HDR/夜景）。绑定时要重绑相机，返回当前生效的处理方式 */
    @PluginMethod
    public void setProcessing(PluginCall call) {
        Boolean on = call.getBoolean("extensions");
        if (on == null) {
            call.reject("缺少 extensions");
            return;
        }
        main.post(() -> {
            try {
                if (useExtensions != on) {
                    useExtensions = on;
                    PreviewView pv = previewView();
                    if (provider != null && pv != null) bind(pv);
                }
                JSObject r = new JSObject();
                r.put("processing", processing);
                call.resolve(r);
            } catch (Throwable e) {
                call.reject("切换处理方式失败：" + e);
            }
        });
    }

    /** 取景框实际露出的区域（归一化 x0,y0,x1,y1），像素分析只看这一块；整幅可见时传 null */
    @PluginMethod
    public void setCrop(PluginCall call) {
        JSObject c = call.getObject("crop");
        FrameAnalyzer a = analyzer;
        if (a == null) {
            call.reject("相机没就绪");
            return;
        }
        if (c == null) a.setCrop(0, 0, 1, 1);
        else a.setCrop(c.optDouble("x0", 0), c.optDouble("y0", 0), c.optDouble("x1", 1), c.optDouble("y1", 1));
        call.resolve();
    }

    /** cover=true 全屏铺满（裁两侧）；false 整幅 4:3 上下留黑边 */
    @PluginMethod
    public void setFit(PluginCall call) {
        Boolean c = call.getBoolean("cover");
        cover = c != null && c;
        main.post(() -> {
            try {
                PreviewView pv = previewView();
                if (pv != null) pv.setScaleType(cover ? PreviewView.ScaleType.FILL_CENTER : PreviewView.ScaleType.FIT_CENTER);
                call.resolve();
            } catch (Throwable e) {
                call.reject("切换画幅失败：" + e);
            }
        });
    }

    /**
     * 全像素拍照。crop 是取景框可见区域（归一化 x0,y0,x1,y1，整幅可见时传 null）；
     * save=true 存进相册；thumbWidth>0 时顺便返回一张缩略图的 data URL（给模型看图用）
     */
    @PluginMethod
    public void capture(PluginCall call) {
        if (imageCapture == null) {
            call.reject("相机没就绪");
            return;
        }
        final JSObject crop = call.getObject("crop");
        final boolean save = !Boolean.FALSE.equals(call.getBoolean("save"));
        Integer tw = call.getInt("thumbWidth");
        final int thumbWidth = tw == null ? 0 : tw;
        // mode="preview"：系统全像素拍完后缩到 1440p + 轻锐化，观感接近取景器（缩图藏噪点）；"full" 原样
        final boolean previewLook = "preview".equals(call.getString("mode"));
        File file = new File(getContext().getCacheDir(), "nc-" + System.currentTimeMillis() + ".jpg");
        ImageCapture.OutputFileOptions opts = new ImageCapture.OutputFileOptions.Builder(file).build();
        // 前置：存下来的图也按预览那样左右镜像，和网页版行为一致
        imageCapture.takePicture(
            opts,
            exec,
            new ImageCapture.OnImageSavedCallback() {
                @Override
                public void onImageSaved(ImageCapture.OutputFileResults results) {
                    try {
                        Bitmap bmp = loadUpright(file);
                        file.delete();
                        if (previewLook) {
                            Bitmap look = previewLook(bmp);
                            bmp.recycle();
                            bmp = look;
                        }
                        call.resolve(finishPhoto(bmp, crop, save, thumbWidth));
                    } catch (Exception e) {
                        file.delete();
                        call.reject("处理照片失败：" + e.getMessage(), e);
                    }
                }

                @Override
                public void onError(ImageCaptureException e) {
                    file.delete();
                    call.reject("拍照失败：" + e.getMessage(), e);
                }
            }
        );
    }

    // ---------- 内部 ----------

    private void bind(PreviewView pv) throws Exception {
        provider.unbindAll();
        Preview preview = new Preview.Builder().build();
        preview.setSurfaceProvider(pv.getSurfaceProvider());
        imageCapture = new ImageCapture.Builder()
            .setCaptureMode(ImageCapture.CAPTURE_MODE_MAXIMIZE_QUALITY)
            .build();
        // 分析图固定 4:3，和预览 / 拍照同一块传感器裁切；只要最新帧，处理不过来就丢
        ImageAnalysis analysis = new ImageAnalysis.Builder()
            .setResolutionSelector(
                // 只用小图做分析：挂一路大分辨率 YUV 流会让小米的预览处理降级（取景器发灰，踩过）
                new ResolutionSelector.Builder().setAspectRatioStrategy(AspectRatioStrategy.RATIO_4_3_FALLBACK_AUTO_STRATEGY).build()
            )
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_YUV_420_888)
            .build();
        if (analyzer != null) analysis.setAnalyzer(exec, analyzer);
        CameraSelector base = new CameraSelector.Builder().requireLensFacing(facing).build();
        // 优先用厂商扩展（夜景 / HDR 多帧合成），成片明显更干净；扩展和实时分析不能共存时退回标准处理
        processing = "standard";
        String ext = useExtensions ? pickExtension(base, true) : null;
        if (ext != null) {
            try {
                camera = provider.bindToLifecycle(getActivity(), extensionSelector(base, ext), preview, imageCapture, analysis);
                processing = ext;
                return;
            } catch (Throwable e) {
                Log.w("NativeCamera", "扩展 " + ext + " 绑定失败，退回标准处理", e);
            }
        }
        camera = provider.bindToLifecycle(getActivity(), base, preview, imageCapture, analysis);
    }

    /** 这颗镜头支持哪种厂商扩展：自动 > HDR > 夜景；withAnalysis 时还要能和实时分析共存。都不支持返回 null */
    private String pickExtension(CameraSelector base, boolean withAnalysis) {
        try {
            ExtensionsManager m = extensionsManager();
            for (String name : new String[] { "auto", "hdr", "night" }) {
                int ext = extCode(name);
                if (m.isExtensionAvailable(base, ext) && (!withAnalysis || m.isImageAnalysisSupported(base, ext))) return name;
            }
        } catch (Throwable e) {
            Log.w("NativeCamera", "查厂商扩展失败", e);
        }
        return null;
    }

    private CameraSelector extensionSelector(CameraSelector base, String ext) throws Exception {
        return extensionsManager().getExtensionEnabledCameraSelector(base, extCode(ext));
    }

    private static int extCode(String name) {
        return name.equals("night") ? ExtensionMode.NIGHT : name.equals("hdr") ? ExtensionMode.HDR : ExtensionMode.AUTO;
    }

    private ExtensionsManager extensionsManager() throws Exception {
        if (extManager != null) return extManager;
        extManager = ExtensionsManager.getInstanceAsync(getContext(), provider).get(3, java.util.concurrent.TimeUnit.SECONDS);
        return extManager;
    }

    /** 当前镜头的变焦范围、朝向，以及画面在屏幕方向上的宽高比（JS 的叠加层要按它算位置） */
    private JSObject describe() {
        ZoomState z = camera.getCameraInfo().getZoomState().getValue();
        JSObject r = new JSObject();
        r.put("zoomMin", z.getMinZoomRatio());
        r.put("zoomMax", z.getMaxZoomRatio());
        r.put("zoom", z.getZoomRatio());
        r.put("facing", facing == CameraSelector.LENS_FACING_FRONT ? "front" : "back");
        r.put("processing", processing);
        try {
            Size s = imageCapture.getResolutionInfo().getResolution();
            int rot = imageCapture.getResolutionInfo().getRotationDegrees();
            int w = s.getWidth(), h = s.getHeight();
            if (rot == 90 || rot == 270) { int t = w; w = h; h = t; }
            r.put("frameWidth", w);
            r.put("frameHeight", h);
        } catch (Exception ignore) {
            r.put("frameWidth", 3);
            r.put("frameHeight", 4);
        }
        return r;
    }

    private static int clamp(int v) {
        return v < 0 ? 0 : v > 255 ? 255 : v;
    }

    /** 预览风：长边缩到 ≤1920（4:3 下约 1440p），再做一遍轻度非锐化掩模（缩图 + 锐化 ≈ 取景器的观感） */
    private Bitmap previewLook(Bitmap src) {
        int w = src.getWidth(), h = src.getHeight();
        int target = Math.min(w, h) > 1440 ? 1440 * 4 / 3 : 0;
        Bitmap small = src;
        if (target > 0) {
            float k = target / (float) w;
            small = Bitmap.createScaledBitmap(src, Math.round(w * k), Math.round(h * k), true);
        }
        int sw = small.getWidth(), sh = small.getHeight();
        int[] px = new int[sw * sh];
        small.getPixels(px, 0, sw, 0, 0, sw, sh);
        int[] lum = new int[sw * sh];
        for (int i = 0; i < px.length; i++) lum[i] = ((px[i] >> 16) & 0xff) * 77 + ((px[i] >> 8) & 0xff) * 150 + (px[i] & 0xff) * 29 >> 8;
        // 3x3 高斯近似（分离：1 2 1）
        int[] blur = new int[sw * sh];
        for (int y = 0; y < sh; y++) for (int x = 0; x < sw; x++) {
            int i = y * sw + x, xm = Math.max(0, x - 1), xp = Math.min(sw - 1, x + 1);
            blur[i] = (lum[y * sw + xm] + 2 * lum[i] + lum[y * sw + xp]) >> 2;
        }
        int[] blur2 = new int[sw * sh];
        for (int y = 0; y < sh; y++) {
            int ym = Math.max(0, y - 1), yp = Math.min(sh - 1, y + 1);
            for (int x = 0; x < sw; x++) blur2[y * sw + x] = (blur[ym * sw + x] + 2 * blur[y * sw + x] + blur[yp * sw + x]) >> 2;
        }
        // 三个旋钮：锐化强度、对比度、饱和度。取景器观感 ≈ 1.0 / 1.08 / 1.06；过了会有白边就说一声调回来
        final float amount = 1.0f, contrast = 1.08f, saturation = 1.06f;
        for (int i = 0; i < px.length; i++) {
            float d = (lum[i] - blur2[i]) * amount;
            float r = ((px[i] >> 16) & 0xff) + d, g = ((px[i] >> 8) & 0xff) + d, b = (px[i] & 0xff) + d;
            r = (r - 128) * contrast + 128;
            g = (g - 128) * contrast + 128;
            b = (b - 128) * contrast + 128;
            float l = 0.299f * r + 0.587f * g + 0.114f * b;
            r = l + (r - l) * saturation;
            g = l + (g - l) * saturation;
            b = l + (b - l) * saturation;
            px[i] = 0xff000000 | (clamp((int) r) << 16) | (clamp((int) g) << 8) | clamp((int) b);
        }
        Bitmap out = Bitmap.createBitmap(px, sw, sh, Bitmap.Config.ARGB_8888);
        if (small != src) small.recycle();
        return out;
    }

    /** 已转正的整幅 → 按取景框裁切 → 前置镜像 → JPEG；存相册 + 可选缩略图 */
    private JSObject finishPhoto(Bitmap src, JSObject crop, boolean save, int thumbWidth) throws Exception {
        Bitmap bmp = src;
        boolean mirror = facing == CameraSelector.LENS_FACING_FRONT;
        if (crop != null && (crop.optDouble("x0", 0) != 0 || crop.optDouble("y0", 0) != 0 || crop.optDouble("x1", 1) != 1 || crop.optDouble("y1", 1) != 1)) {
            int w = bmp.getWidth(), h = bmp.getHeight();
            int x0 = (int) Math.round(crop.optDouble("x0", 0) * w), y0 = (int) Math.round(crop.optDouble("y0", 0) * h);
            int x1 = (int) Math.round(crop.optDouble("x1", 1) * w), y1 = (int) Math.round(crop.optDouble("y1", 1) * h);
            x0 = Math.max(0, Math.min(w - 1, x0));
            y0 = Math.max(0, Math.min(h - 1, y0));
            x1 = Math.max(x0 + 1, Math.min(w, x1));
            y1 = Math.max(y0 + 1, Math.min(h, y1));
            Bitmap c = Bitmap.createBitmap(bmp, x0, y0, x1 - x0, y1 - y0);
            if (c != bmp && src != bmp) bmp.recycle();
            bmp = c;
        }
        if (mirror) {
            Matrix m = new Matrix();
            m.preScale(-1, 1);
            Bitmap c = Bitmap.createBitmap(bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), m, true);
            if (c != bmp && src != bmp) bmp.recycle();
            bmp = c;
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        bmp.compress(Bitmap.CompressFormat.JPEG, 95, out);
        byte[] bytes = out.toByteArray();
        JSObject ret = new JSObject();
        ret.put("width", bmp.getWidth());
        ret.put("height", bmp.getHeight());
        if (save) PhotoSaverPlugin.insertToGallery(getContext(), bytes, "photo-coach-" + System.currentTimeMillis() + ".jpg", "image/jpeg");
        if (thumbWidth > 0) {
            int th = Math.max(1, Math.round((float) thumbWidth * bmp.getHeight() / bmp.getWidth()));
            Bitmap thumb = Bitmap.createScaledBitmap(bmp, thumbWidth, th, true);
            ByteArrayOutputStream to = new ByteArrayOutputStream();
            thumb.compress(Bitmap.CompressFormat.JPEG, 80, to);
            ret.put("thumb", "data:image/jpeg;base64," + Base64.encodeToString(to.toByteArray(), Base64.NO_WRAP));
        }
        if (bmp != src) bmp.recycle();
        return ret;
    }

    /** 解码并按 EXIF 转正；限制在 4096 以内，避免 12MP 位图在低端机上爆内存 */
    private Bitmap loadUpright(File file) throws IOException {
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(file.getAbsolutePath(), o);
        int sample = 1;
        while (o.outWidth / sample > 4096 || o.outHeight / sample > 4096) sample *= 2;
        BitmapFactory.Options o2 = new BitmapFactory.Options();
        o2.inSampleSize = sample;
        Bitmap bmp = BitmapFactory.decodeFile(file.getAbsolutePath(), o2);
        if (bmp == null) throw new IOException("解码失败");
        int orientation = ExifInterface.ORIENTATION_NORMAL;
        try (FileInputStream in = new FileInputStream(file)) {
            orientation = new ExifInterface(in).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
        } catch (Exception ignore) {
        }
        Matrix m = new Matrix();
        switch (orientation) {
            case ExifInterface.ORIENTATION_ROTATE_90: m.postRotate(90); break;
            case ExifInterface.ORIENTATION_ROTATE_180: m.postRotate(180); break;
            case ExifInterface.ORIENTATION_ROTATE_270: m.postRotate(270); break;
            case ExifInterface.ORIENTATION_FLIP_HORIZONTAL: m.preScale(-1, 1); break;
            case ExifInterface.ORIENTATION_FLIP_VERTICAL: m.preScale(1, -1); break;
            default: return bmp;
        }
        return Bitmap.createBitmap(bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), m, true);
    }
}
