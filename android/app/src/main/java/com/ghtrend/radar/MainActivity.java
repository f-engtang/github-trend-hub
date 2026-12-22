package com.ghtrend.radar;

import android.graphics.Color;
import android.os.Bundle;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final int DARK_BG = Color.parseColor("#0A0E14");

    private InstallerBridge installerBridge;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        applyWindowBackgrounds();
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
     * 系统栏安全区交给 Capacitor 的 SystemBars 处理：
     * 新版 WebView 边到边显示时它会向页面注入 --safe-area-inset-top/bottom 等 CSS 变量，
     * 页面顶栏与弹窗按这些变量自行留出状态栏/导航栏高度；旧版 WebView 则由它给原生容器加边距。
     * 这里只负责窗口底色，避免标题栏/状态栏区域露出系统默认浅色背景。
     */
    private void applyWindowBackgrounds() {
        try {
            findViewById(android.R.id.content).setBackgroundColor(DARK_BG);
            getBridge().getWebView().setBackgroundColor(DARK_BG);
        } catch (Exception ignored) {
            // 个别 ROM 上设置失败时保持系统默认背景
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        if (installerBridge != null) installerBridge.retryPendingInstall();
    }
}
