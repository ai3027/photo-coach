package app.photocoach.app;

import android.content.Context;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.view.Surface;
import com.getcapacitor.JSObject;

/**
 * 加速度计水平仪：算手机相对重力左右歪了多少度，以 "level" 事件推给 JS 画地平线。
 * 比靠图像边缘找地平线可靠得多（室内杂物、半身人像都会把图像法带偏）。
 * roll > 0 = 手机右侧往下歪（从使用者角度看顺时针），和图像里地平线"向右上翘"对应，JS 侧取负。
 */
final class LevelSensor implements SensorEventListener {
    public interface Sink {
        void emit(String event, JSObject data);
    }

    private static final long INTERVAL_MS = 120;

    private final SensorManager sm;
    private final Sensor acc;
    private final Sink sink;
    private int displayRotation = Surface.ROTATION_0;
    private long last = 0;
    private double smooth = Double.NaN;

    LevelSensor(Context ctx, Sink sink) {
        this.sm = (SensorManager) ctx.getSystemService(Context.SENSOR_SERVICE);
        this.acc = sm == null ? null : sm.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        this.sink = sink;
    }

    boolean available() {
        return acc != null;
    }

    void setDisplayRotation(int r) {
        displayRotation = r;
    }

    void start() {
        if (acc != null) sm.registerListener(this, acc, SensorManager.SENSOR_DELAY_UI);
    }

    void stop() {
        if (acc != null) sm.unregisterListener(this);
    }

    @Override
    public void onSensorChanged(SensorEvent e) {
        long t = System.currentTimeMillis();
        if (t - last < INTERVAL_MS) return;
        last = t;
        float x = e.values[0], y = e.values[1];
        // 换到屏幕坐标：屏幕的"右"和"上"
        float xr, yr;
        switch (displayRotation) {
            case Surface.ROTATION_90: xr = y; yr = -x; break;
            case Surface.ROTATION_180: xr = -x; yr = -y; break;
            case Surface.ROTATION_270: xr = -y; yr = x; break;
            default: xr = x; yr = y;
        }
        double roll = Math.toDegrees(Math.atan2(-xr, yr));
        // 轻微低通，数字不抖
        smooth = Double.isNaN(smooth) ? roll : smooth * 0.6 + roll * 0.4;
        JSObject ev = new JSObject();
        ev.put("roll", Math.round(smooth * 10) / 10.0);
        sink.emit("level", ev);
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {}
}
