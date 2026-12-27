package app.photocoach.app;

import android.content.ContentValues;
import android.content.Context;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

/**
 * 把网页拍下来的照片存进系统相册（Pictures/PhotoCoach）。
 * Android 10+ 走 MediaStore，不需要存储权限；更老系统写公共目录后通知媒体库扫描。
 */
@CapacitorPlugin(name = "PhotoSaver")
public class PhotoSaverPlugin extends Plugin {

    @PluginMethod
    public void saveImage(PluginCall call) {
        String base64 = call.getString("base64");
        String name = call.getString("filename", "photo-coach.jpg");
        if (base64 == null || base64.isEmpty()) {
            call.reject("缺少 base64 数据");
            return;
        }
        byte[] bytes;
        try {
            bytes = Base64.decode(base64, Base64.DEFAULT);
        } catch (Exception e) {
            call.reject("base64 解码失败：" + e.getMessage(), e);
            return;
        }
        try {
            insertToGallery(getContext(), bytes, name, name.endsWith(".png") ? "image/png" : "image/jpeg");
            call.resolve();
        } catch (Exception e) {
            call.reject("保存失败：" + e.getMessage(), e);
        }
    }

    /** 把一张图的字节存进系统相册（Pictures/PhotoCoach）。Android 10+ 走 MediaStore，更老系统写公共目录后通知媒体库扫描。 */
    static void insertToGallery(Context ctx, byte[] bytes, String name, String mime) throws Exception {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
            values.put(MediaStore.Images.Media.MIME_TYPE, mime);
            values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/PhotoCoach");
            values.put(MediaStore.Images.Media.IS_PENDING, 1);
            Uri uri = ctx.getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new RuntimeException("MediaStore 拒绝写入");
            try (OutputStream out = ctx.getContentResolver().openOutputStream(uri)) {
                out.write(bytes);
            }
            values.clear();
            values.put(MediaStore.Images.Media.IS_PENDING, 0);
            ctx.getContentResolver().update(uri, values, null, null);
        } else {
            File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "PhotoCoach");
            if (!dir.exists() && !dir.mkdirs()) throw new RuntimeException("无法创建目录 " + dir);
            File file = new File(dir, name);
            try (OutputStream out = new FileOutputStream(file)) {
                out.write(bytes);
            }
            MediaScannerConnection.scanFile(ctx, new String[] { file.getAbsolutePath() }, new String[] { mime }, null);
        }
    }
}
