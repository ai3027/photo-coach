package app.photocoach.app;

import android.graphics.Bitmap;
import android.graphics.Matrix;
import android.graphics.Rect;
import android.util.Base64;
import androidx.annotation.NonNull;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageProxy;
import com.google.mediapipe.framework.image.BitmapImageBuilder;
import com.google.mediapipe.framework.image.MPImage;
import com.google.mediapipe.tasks.core.BaseOptions;
import com.google.mediapipe.tasks.core.Delegate;
import com.google.mediapipe.tasks.vision.core.RunningMode;
import com.google.mediapipe.tasks.vision.imageclassifier.ImageClassifier;
import com.google.mediapipe.tasks.vision.imageclassifier.ImageClassifierResult;
import com.google.mediapipe.tasks.components.containers.Category;
import com.google.mediapipe.tasks.components.containers.Classifications;
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarker;
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarkerResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.nio.ByteBuffer;
import java.util.List;
import org.json.JSONObject;

/**
 * 每帧做两件事，结果通过插件事件推给 JS：
 *  1. "pose"  —— MediaPipe Pose Landmarker（lite，GPU，失败退 CPU）的 33 个关键点，
 *                归一化到"转正后的整幅画面"坐标，和网页版 Chrome 视频帧的坐标约定一致；
 *  2. "frame" —— 取景框可见区域缩成 96×54 的 RGB 缩略图（base64），JS 侧 cv.js 的像素分析
 *                （亮度九宫格 / 主色 / 天空绿色暖色占比 / 地平线）原样复用，不用把算法再写一遍。
 * 分析图固定按 4:3 选分辨率，和拍照 / 预览同一块传感器裁切，关键点才能直接对应到预览上。
 */
final class FrameAnalyzer implements ImageAnalysis.Analyzer {
    static final int AW = 96, AH = 54;
    private static final long POSE_INTERVAL_MS = 90, FRAME_INTERVAL_MS = 220, CLS_INTERVAL_MS = 3000;

    public interface Sink {
        void emit(String event, JSObject data);
    }

    private final android.content.Context ctx;
    private final Sink sink;
    private PoseLandmarker pose = null;
    private boolean poseFailed = false;
    private String poseError = null;
    private boolean cpuFallbackTried = false;
    // 可见区域（归一化），JS 在取景框变化时 setCrop 进来；front 时按预览的镜像方式取像素
    private volatile double cx0 = 0, cy0 = 0, cx1 = 1, cy1 = 1;
    private volatile boolean front = false;
    private long lastPose = 0, lastFrame = 0, lastCls = 0;
    private final Object latestLock = new Object();
    private Bitmap latest = null;
    private long latestAt = 0;
    private ImageClassifier classifier = null;
    private boolean clsFailed = false;

    FrameAnalyzer(android.content.Context ctx, Sink sink) {
        this.ctx = ctx;
        this.sink = sink;
    }

    void setCrop(double x0, double y0, double x1, double y1) {
        cx0 = x0;
        cy0 = y0;
        cx1 = x1;
        cy1 = y1;
    }

    void setFront(boolean f) {
        front = f;
    }

    void close() {
        synchronized (latestLock) {
            if (latest != null) latest.recycle();
            latest = null;
        }
        if (pose != null) {
            pose.close();
            pose = null;
        }
        if (classifier != null) {
            classifier.close();
            classifier = null;
        }
    }

    // ---------- 场景分类（EfficientNet-Lite0，和网页版同一个模型） ----------

    /** 可见区域中心正方形缩到 224 交给模型；返回 [{name, score}]，取逗号前的标签、小写、丢掉没名字的 */
    private synchronized JSObject classify(Bitmap upright) {
        if (classifier == null) {
            try {
                classifier = ImageClassifier.createFromOptions(
                    ctx,
                    ImageClassifier.ImageClassifierOptions.builder()
                        .setBaseOptions(BaseOptions.builder().setModelAssetPath("public/vendor/models/efficientnet_lite0.tflite").setDelegate(Delegate.CPU).build())
                        .setMaxResults(5)
                        .setScoreThreshold(0.04f)
                        .build()
                );
            } catch (Throwable e) {
                clsFailed = true;
                JSObject ev = new JSObject();
                ev.put("error", "场景分类模型不可用：" + e);
                return ev;
            }
        }
        try {
            int w = upright.getWidth(), h = upright.getHeight();
            int rx0 = (int) Math.round(cx0 * w), ry0 = (int) Math.round(cy0 * h);
            int rx1 = (int) Math.round(cx1 * w), ry1 = (int) Math.round(cy1 * h);
            rx0 = Math.max(0, Math.min(w - 1, rx0));
            ry0 = Math.max(0, Math.min(h - 1, ry0));
            rx1 = Math.max(rx0 + 1, Math.min(w, rx1));
            ry1 = Math.max(ry0 + 1, Math.min(h, ry1));
            int side = Math.min(rx1 - rx0, ry1 - ry0);
            int sx = rx0 + (rx1 - rx0 - side) / 2, sy = ry0 + (ry1 - ry0 - side) / 2;
            Bitmap square = Bitmap.createBitmap(upright, sx, sy, side, side);
            Bitmap input = Bitmap.createScaledBitmap(square, 224, 224, true);
            if (input != square) square.recycle();
            try {
                ImageClassifierResult res = classifier.classify(new BitmapImageBuilder(input).build());
                JSArray arr = new JSArray();
                for (Classifications group : res.classificationResult().classifications()) {
                    for (Category c : group.categories()) {
                        String name = c.categoryName() != null ? c.categoryName() : c.displayName();
                        if (name == null) continue;
                        name = name.split(",")[0].trim().toLowerCase();
                        if (name.isEmpty() || name.matches("[a-z]?\\d+")) continue; // 没有标签名、只有序号
                        JSObject o = new JSObject();
                        o.put("name", name);
                        o.put("score", (double) c.score());
                        arr.put(o);
                    }
                }
                JSObject ev = new JSObject();
                ev.put("labels", arr);
                return ev;
            } finally {
                input.recycle();
            }
        } catch (Throwable e) {
            clsFailed = true;
            JSObject ev = new JSObject();
            ev.put("error", "场景分类失败：" + e);
            return ev;
        }
    }

    @Override
    public void analyze(@NonNull ImageProxy proxy) {
        long t0 = System.currentTimeMillis();
        boolean doPose = t0 - lastPose >= POSE_INTERVAL_MS && !poseFailed;
        boolean doFrame = t0 - lastFrame >= FRAME_INTERVAL_MS;
        boolean doCls = t0 - lastCls >= CLS_INTERVAL_MS && !clsFailed;
        if (!doPose && !doFrame && !doCls) {
            proxy.close();
            return;
        }
        Bitmap upright;
        try {
            upright = toUprightBitmap(proxy);
        } catch (Exception e) {
            proxy.close();
            return;
        } finally {
            proxy.close();
        }
        // 留一份给"预览风"拍照用；分析本身用缩小版，省 CPU
        synchronized (latestLock) {
            if (latest != null) latest.recycle();
            latest = upright;
            latestAt = t0;
        }
        Bitmap small = Bitmap.createScaledBitmap(upright, 640, Math.max(1, Math.round(640f * upright.getHeight() / upright.getWidth())), true);
        try {
            if (doPose) {
                lastPose = t0;
                JSObject ev = detectPose(small, t0);
                if (ev != null) sink.emit("pose", ev);
            }
            if (doFrame) {
                lastFrame = t0;
                sink.emit("frame", thumbnail(upright));
            }
            if (doCls) {
                lastCls = t0;
                JSObject labels = classify(small);
                if (labels != null) sink.emit("labels", labels);
            }
        } finally {
            small.recycle();
        }
    }

    /** 最近 maxAgeMs 内的一帧（已转正，整幅）。调用方负责 recycle。拿不到返回 null */
    Bitmap takeLatestFrame(long maxAgeMs) {
        synchronized (latestLock) {
            if (latest == null || System.currentTimeMillis() - latestAt > maxAgeMs) return null;
            return latest.copy(Bitmap.Config.ARGB_8888, false);
        }
    }

    // ---------- 姿态 ----------

    private synchronized PoseLandmarker landmarker() {
        if (pose != null || poseFailed) return pose;
        RunningMode mode = RunningMode.VIDEO;
        try {
            pose = build(Delegate.GPU, mode);
        } catch (Throwable e) {
            if (cpuFallbackTried) {
                poseFailed = true;
                poseError = "姿态模型加载失败：" + e;
                return null;
            }
            cpuFallbackTried = true;
            try {
                pose = build(Delegate.CPU, mode);
            } catch (Throwable e2) {
                poseFailed = true;
                poseError = "姿态模型加载失败：" + e2;
                return null;
            }
        }
        return pose;
    }

    private PoseLandmarker build(Delegate delegate, RunningMode mode) {
        // 模型就在 WebView 的静态资源里（cap sync 生成的 assets/public/），不用再拷一份
        BaseOptions base = BaseOptions.builder()
            .setModelAssetPath("public/vendor/models/pose_landmarker_lite.task")
            .setDelegate(delegate)
            .build();
        PoseLandmarker.PoseLandmarkerOptions opts = PoseLandmarker.PoseLandmarkerOptions.builder()
            .setBaseOptions(base)
            .setRunningMode(mode)
            .setNumPoses(1)
            .setMinPoseDetectionConfidence(0.5f)
            .setMinPosePresenceConfidence(0.5f)
            .setMinTrackingConfidence(0.5f)
            .setOutputSegmentationMasks(false)
            .build();
        return PoseLandmarker.createFromOptions(ctx, opts);
    }

    private JSObject detectPose(Bitmap upright, long t) {
        PoseLandmarker pl = landmarker();
        if (pl == null) {
            if (poseError != null) {
                JSObject ev = new JSObject();
                ev.put("error", poseError);
                poseError = null;
                return ev;
            }
            return null;
        }
        try {
            MPImage img = new BitmapImageBuilder(upright).build();
            PoseLandmarkerResult res = pl.detectForVideo(img, t);
            List<List<com.google.mediapipe.tasks.components.containers.NormalizedLandmark>> all = res.landmarks();
            JSObject ev = new JSObject();
            if (all == null || all.isEmpty()) {
                ev.put("lms", JSONObject.NULL);
                return ev;
            }
            JSArray arr = new JSArray();
            for (com.google.mediapipe.tasks.components.containers.NormalizedLandmark lm : all.get(0)) {
                JSArray p = new JSArray();
                p.put((double) lm.x());
                p.put((double) lm.y());
                p.put((double) lm.z());
                p.put((double) lm.visibility().orElse(0f));
                arr.put(p);
            }
            ev.put("lms", arr);
            return ev;
        } catch (Throwable e) {
            // GPU 在部分机型要到推理阶段才报错：换成 CPU 再试一次
            try {
                pl.close();
            } catch (Throwable ignore) {
            }
            pose = null;
            if (!cpuFallbackTried) {
                cpuFallbackTried = true;
                return null;
            }
            poseFailed = true;
            JSObject ev = new JSObject();
            ev.put("error", "姿态推理失败：" + e);
            return ev;
        }
    }

    // ---------- 像素缩略图 ----------

    /** 把转正后的整幅画面按可见区域裁切、必要时左右镜像，拉伸成 96×54，RGB 顺序 */
    private JSObject thumbnail(Bitmap upright) {
        int w = upright.getWidth(), h = upright.getHeight();
        int[] px = new int[w * h];
        upright.getPixels(px, 0, w, 0, 0, w, h);
        int rx0 = (int) Math.round(cx0 * w), ry0 = (int) Math.round(cy0 * h);
        int rx1 = (int) Math.round(cx1 * w), ry1 = (int) Math.round(cy1 * h);
        rx0 = Math.max(0, Math.min(w - 1, rx0));
        ry0 = Math.max(0, Math.min(h - 1, ry0));
        rx1 = Math.max(rx0 + 1, Math.min(w, rx1));
        ry1 = Math.max(ry0 + 1, Math.min(h, ry1));
        int rw = rx1 - rx0, rh = ry1 - ry0;
        byte[] out = new byte[AW * AH * 3];
        for (int y = 0; y < AH; y++) {
            int sy = ry0 + (int) ((y + 0.5) * rh / AH);
            for (int x = 0; x < AW; x++) {
                int sx = front ? rx1 - 1 - (int) ((x + 0.5) * rw / AW) : rx0 + (int) ((x + 0.5) * rw / AW);
                int p = px[sy * w + sx];
                int i = (y * AW + x) * 3;
                out[i] = (byte) ((p >> 16) & 0xff);
                out[i + 1] = (byte) ((p >> 8) & 0xff);
                out[i + 2] = (byte) (p & 0xff);
            }
        }
        JSObject ev = new JSObject();
        ev.put("w", AW);
        ev.put("h", AH);
        ev.put("rgb", Base64.encodeToString(out, Base64.NO_WRAP));
        return ev;
    }

    // ---------- YUV → 转正位图 ----------

    private static Bitmap toUprightBitmap(ImageProxy proxy) {
        android.media.Image img = proxy.getImage();
        int w = proxy.getWidth(), h = proxy.getHeight();
        Rect crop = proxy.getCropRect();
        android.media.Image.Plane[] planes = img.getPlanes();
        ByteBuffer yBuf = planes[0].getBuffer(), uBuf = planes[1].getBuffer(), vBuf = planes[2].getBuffer();
        int yRow = planes[0].getRowStride(), uRow = planes[1].getRowStride(), vRow = planes[2].getRowStride();
        int uPix = Math.max(1, planes[1].getPixelStride()), vPix = Math.max(1, planes[2].getPixelStride());
        int[] out = new int[w * h];
        for (int j = 0; j < h; j++) {
            int yBase = (crop.top + j) * yRow + crop.left;
            int uvRowOff = ((crop.top + j) >> 1) * uRow;
            int uvRowOffV = ((crop.top + j) >> 1) * vRow;
            int uvX0 = (crop.left >> 1);
            for (int i = 0; i < w; i++) {
                int Y = yBuf.get(yBase + i) & 0xff;
                int uvX = (uvX0 + (i >> 1));
                int U = uBuf.get(uvRowOff + uvX * uPix) & 0xff;
                int V = vBuf.get(uvRowOffV + uvX * vPix) & 0xff;
                // 相机 YUV 是有限范围（黑 16 / 白 235）：先展开到全范围，再按 BT.601 转 RGB。
                // 少了展开这一步就会发灰发粉、黑位抬高（踩过）
                float fy = (Y - 16) * 1.164f;
                float fu = U - 128, fv = V - 128;
                int r = (int) (fy + 1.596f * fv);
                int g = (int) (fy - 0.391f * fu - 0.813f * fv);
                int b = (int) (fy + 2.018f * fu);
                out[j * w + i] = 0xff000000 | (clamp(r) << 16) | (clamp(g) << 8) | clamp(b);
            }
        }
        Bitmap bmp = Bitmap.createBitmap(out, w, h, Bitmap.Config.ARGB_8888);
        int rot = proxy.getImageInfo().getRotationDegrees();
        if (rot == 0) return bmp;
        Matrix m = new Matrix();
        m.postRotate(rot);
        Bitmap rotated = Bitmap.createBitmap(bmp, 0, 0, w, h, m, true);
        if (rotated != bmp) bmp.recycle();
        return rotated;
    }

    private static int clamp(int v) {
        return v < 0 ? 0 : v > 255 ? 255 : v;
    }
}
