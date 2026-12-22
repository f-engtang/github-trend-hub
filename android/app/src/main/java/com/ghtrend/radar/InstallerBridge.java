package com.ghtrend.radar;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 应用内一键更新桥：WebView 调用 downloadAndInstall(url, version)，
 * 原生线程下载 APK 到应用缓存目录，完成后通过 FileProvider 调起系统安装器，进度回传 JS。
 */
public class InstallerBridge {
    private final Activity activity;
    private final WebView webView;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicBoolean downloading = new AtomicBoolean(false);
    private volatile File pendingApk = null;
    private volatile boolean waitingPermission = false;

    public InstallerBridge(Activity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
    }

    /**
     * 返回当前安装包的 versionName（如 1.2.5）。
     * 安卓端使用独立版本号，页面用它和版本清单里的 android 版本比较，桌面端升级不会触发安卓端提示。
     */
    @JavascriptInterface
    public String getAppVersion() {
        try {
            String versionName = activity.getPackageManager()
                    .getPackageInfo(activity.getPackageName(), 0).versionName;
            return versionName == null ? "" : versionName;
        } catch (Exception error) {
            return "";
        }
    }

    /** 在系统浏览器中打开外部链接（项目仓库、发布页等） */
    @JavascriptInterface
    public void openExternal(final String url) {
        if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) return;
        mainHandler.post(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(intent);
            } catch (Exception ignored) { /* 没有可用浏览器时忽略 */ }
        });
    }

    @JavascriptInterface
    public void downloadAndInstall(String url, String version) {
        if (url == null || url.isEmpty()) {
            notifyJs("error", "缺少下载地址", -1);
            return;
        }
        if (!url.startsWith("http://") && !url.startsWith("https://")) {
            notifyJs("error", "下载地址无效", -1);
            return;
        }
        if (!downloading.compareAndSet(false, true)) return;
        new Thread(() -> download(url)).start();
    }

    /**
     * 应用启动时清理上一轮更新残留的安装包（只清缓存目录，不影响已安装的应用）。
     * 每次更新都重新下载对应版本的 APK，绝不复用缓存里的旧包，避免二次更新装回旧版本。
     */
    public void cleanupStale() {
        File dir = new File(activity.getCacheDir(), "updates");
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File file : files) {
            try {
                if (file.isFile()) file.delete();
            } catch (Exception ignored) { /* 忽略单个文件删除失败 */ }
        }
    }

    /**
     * 页面切换深浅主题时同步系统栏区域底色与状态栏图标颜色（安卓原生壳）。
     * 由前端 GTHInstaller.setChromeColor('#0a0e14' | '#f3f6fb') 调用。
     */
    @JavascriptInterface
    public void setChromeColor(final String color) {
        if (color == null || !color.matches("^#[0-9a-fA-F]{6}$")) return;
        final int background = Color.parseColor(color);
        final boolean light =
                ((0.299 * Color.red(background) + 0.587 * Color.green(background) + 0.114 * Color.blue(background)) / 255.0) > 0.62;
        mainHandler.post(() -> {
            try {
                activity.findViewById(android.R.id.content).setBackgroundColor(background);
                activity.getWindow().getDecorView().setBackgroundColor(background);
                webView.setBackgroundColor(background);
                WindowInsetsControllerCompat controller =
                        WindowCompat.getInsetsController(activity.getWindow(), activity.getWindow().getDecorView());
                controller.setAppearanceLightStatusBars(light);
                controller.setAppearanceLightNavigationBars(light);
            } catch (Exception ignored) { /* 忽略 */ }
        });
    }

    /** 用户从系统「安装未知应用」授权页返回后自动继续安装 */
    public void retryPendingInstall() {
        if (!waitingPermission) return;
        boolean granted = Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                || activity.getPackageManager().canRequestPackageInstalls();
        if (!granted) return;
        waitingPermission = false;
        installPendingOrRequestPermission();
    }

    private File apkFile() {
        File dir = new File(activity.getCacheDir(), "updates");
        if (!dir.exists()) dir.mkdirs();
        return new File(dir, "github-trend-radar-update.apk");
    }

    private void download(String urlString) {
        File outFile = apkFile();
        File tempFile = new File(outFile.getParentFile(), "download.tmp");
        HttpURLConnection connection = null;
        try {
            URL url = new URL(urlString);
            int redirects = 0;
            while (true) {
                connection = (HttpURLConnection) url.openConnection();
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(15000);
                connection.setReadTimeout(30000);
                connection.setRequestProperty("User-Agent", "GitHub-Trend-Radar-Android");
                connection.setRequestProperty("Accept", "*/*");
                int code = connection.getResponseCode();
                if ((code == 301 || code == 302 || code == 303 || code == 307 || code == 308) && redirects < 5) {
                    String location = connection.getHeaderField("Location");
                    connection.disconnect();
                    if (location == null) throw new Exception("下载重定向失败");
                    url = new URL(url, location);
                    redirects++;
                    continue;
                }
                if (code != HttpURLConnection.HTTP_OK) throw new Exception("下载失败 (HTTP " + code + ")");
                break;
            }

            long total = connection.getContentLengthLong();
            long done = 0;
            int lastPercent = -1;
            byte[] buffer = new byte[16384];
            notifyProgress("downloading", total > 0 ? 0 : -1, 0, total);
            try (InputStream in = connection.getInputStream();
                 FileOutputStream fos = new FileOutputStream(tempFile)) {
                int read;
                while ((read = in.read(buffer)) != -1) {
                    fos.write(buffer, 0, read);
                    done += read;
                    int percent = total > 0 ? (int) (done * 100 / total) : -1;
                    if (percent != lastPercent) {
                        lastPercent = percent;
                        notifyProgress("downloading", percent, done, total);
                    }
                }
            } finally {
                connection.disconnect();
            }

            if (done < 1024 * 1024) throw new Exception("安装包下载不完整");
            if (outFile.exists() && !outFile.delete()) throw new Exception("无法替换旧安装包");
            if (!tempFile.renameTo(outFile)) throw new Exception("无法保存安装包");
            pendingApk = outFile;
            notifyProgress("done", 100, done, total > 0 ? total : done);
            installPendingOrRequestPermission();
        } catch (Exception error) {
            if (tempFile.exists()) tempFile.delete();
            String message = error.getMessage();
            notifyJs("error", message != null && !message.isEmpty() ? message : "下载失败，请重试", -1);
        } finally {
            downloading.set(false);
        }
    }

    private void installPendingOrRequestPermission() {
        File apk = pendingApk;
        if (apk == null || !apk.exists()) return;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !activity.getPackageManager().canRequestPackageInstalls()) {
            waitingPermission = true;
            notifyJs("permission", "请在系统设置中允许「安装未知应用」，返回后将自动继续安装", 100);
            mainHandler.post(() -> {
                try {
                    Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + activity.getPackageName()));
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    activity.startActivity(intent);
                } catch (Exception ignored) {
                    // 部分定制系统没有该设置页，保留 pendingApk，用户可手动安装
                }
            });
            return;
        }

        mainHandler.post(() -> {
            try {
                Uri uri = FileProvider.getUriForFile(activity,
                        activity.getPackageName() + ".fileprovider", apk);
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(uri, "application/vnd.android.package-archive");
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                notifyJs("installing", "正在调起系统安装器…", 100);
                pendingApk = null;
                activity.startActivity(intent);
            } catch (Exception error) {
                notifyJs("error", "无法调起系统安装器：" + error.getMessage(), -1);
            }
        });
    }

    private void notifyProgress(String phase, int percent, long received, long total) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("phase", phase);
            payload.put("percent", percent);
            payload.put("received", received);
            payload.put("total", total);
            emit(payload);
        } catch (Exception ignored) { /* 忽略 */ }
    }

    private void notifyJs(String phase, String message, int percent) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("phase", phase);
            payload.put("message", message == null ? "" : message);
            if (percent >= 0) payload.put("percent", percent);
            emit(payload);
        } catch (Exception ignored) { /* 忽略 */ }
    }

    private void emit(JSONObject payload) {
        final String script = "window.GTHInstallProgress && window.GTHInstallProgress(" + payload + ");";
        mainHandler.post(() -> {
            try {
                webView.evaluateJavascript(script, null);
            } catch (Exception ignored) { /* 忽略 */ }
        });
    }
}
