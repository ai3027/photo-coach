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
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // 取景器一打开就要相机，直接申请运行时权限；WebView 的 getUserMedia 依赖它
        requestPermissions(new String[] { Manifest.permission.CAMERA, Manifest.permission.WRITE_EXTERNAL_STORAGE }, 101);
    }
}
