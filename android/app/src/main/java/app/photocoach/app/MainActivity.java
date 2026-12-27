package app.photocoach.app;

import android.Manifest;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // 自定义插件要在 super.onCreate 之前注册
        registerPlugin(PhotoSaverPlugin.class);
        registerPlugin(NativeCameraPlugin.class);
        super.onCreate(savedInstanceState);
        // 原生相机：在 WebView 底下铺一层 CameraX 预览，WebView 背景透明只做 HUD
        NativeCameraPlugin.attachPreview(this);
        EdgeToEdge.enable(this);
        // 取景器一打开就要相机，直接申请运行时权限；原生预览和 WebView 的 getUserMedia 都依赖它
        requestPermissions(new String[] { Manifest.permission.CAMERA, Manifest.permission.WRITE_EXTERNAL_STORAGE }, 101);
    }
}
