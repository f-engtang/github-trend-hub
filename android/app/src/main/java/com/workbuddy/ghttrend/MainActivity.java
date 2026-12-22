package com.workbuddy.ghttrend;

import android.os.Bundle;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private InstallerBridge installerBridge;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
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

    @Override
    public void onResume() {
        super.onResume();
        if (installerBridge != null) installerBridge.retryPendingInstall();
    }
}
