package com.ghtrend.radar;

import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.webkit.WebView;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final int DARK_BG = Color.parseColor("#0A0E14");

    private InstallerBridge installerBridge;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        applySystemBarSafeArea();
        try {
            WebView webView = getBridge().getWebView();
            installerBridge = new InstallerBridge(this, webView);
            // 每次启动先清掉上一轮更新留下的 APK，既释放缓存也避免误用旧包
            try { installerBridge.cleanupStale(); } catch (Exception ignored) { }
            webView.addJavascriptInterface(installerBridge, "GTHInstaller");
        } catch (Exception ignored) {
            // WebView 尚未就绪时忽略，更新仍可回退到浏览器下载
        }
    }

    /**
     * Android 15+ 强制边到边显示，WebView 会延伸到状态栏/导航栏下方导致顶部内容被遮挡。
     * 这里按系统栏、刘海与输入法的安全区给 WebView 加内边距，页面内容就不会再和状态栏重叠。
     */
    private void applySystemBarSafeArea() {
        try {
            final View root = findViewById(android.R.id.content);
            final WebView webView = getBridge().getWebView();
            root.setBackgroundColor(DARK_BG);
            webView.setBackgroundColor(DARK_BG);

            WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
            WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView())
                    .setAppearanceLightStatusBars(false);
            WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView())
                    .setAppearanceLightNavigationBars(false);

            ViewCompat.setOnApplyWindowInsetsListener(webView, (view, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                        WindowInsetsCompat.Type.systemBars()
                                | WindowInsetsCompat.Type.displayCutout()
                                | WindowInsetsCompat.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return windowInsets;
            });
            ViewCompat.requestApplyInsets(webView);
        } catch (Exception ignored) {
            // 个别 ROM 上安全区处理失败时保持系统默认行为
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        if (installerBridge != null) installerBridge.retryPendingInstall();
    }
}
