package me.numnum.app;

import android.content.Context;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.SurfaceTexture;
import android.os.Handler;
import android.os.Looper;
import android.view.Choreographer;
import android.view.TextureView;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.FrameLayout;
import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.VideoSize;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.database.StandaloneDatabaseProvider;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.cache.CacheDataSource;
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor;
import androidx.media3.datasource.cache.SimpleCache;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.util.HashMap;
import java.util.Map;
import org.json.JSONObject;

/**
 * numnum reels played by Android's own video engine (ExoPlayer / Media3), drawn behind the
 * transparent web page, exactly where each reel's video element is (src/lib/native-reels.ts drives
 * it). Each reel the page holds gets a "slot": its own player and picture. The page says where each
 * picture goes on every frame (layout); the player state goes back as "state" events. Downloaded
 * pieces are kept in a disk cache, so a reel seen again plays straight away.
 */
@OptIn(markerClass = UnstableApi.class)
@CapacitorPlugin(name = "ReelPlayer")
public class ReelPlayerPlugin extends Plugin {

    /** Phones have a few video decoders; at most this many reels hold one (the rest come back from the disk cache). */
    private static final int MAX_PREPARED = 3;
    private static SimpleCache cache;
    private FrameLayout container;
    private final Map<String, Slot> slots = new HashMap<>();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            for (Slot s : slots.values()) s.send();
            if (slots.isEmpty()) ticking = false;
            else main.postDelayed(this, 250);
        }
    };
    private boolean ticking = false;

    private static synchronized SimpleCache cache(Context ctx) {
        if (cache == null) {
            File dir = new File(ctx.getCacheDir(), "reels");
            cache = new SimpleCache(dir, new LeastRecentlyUsedCacheEvictor(300L * 1024 * 1024), new StandaloneDatabaseProvider(ctx));
        }
        return cache;
    }

    /**
     * Every screen refresh, pictures on a moving page are moved on to where the page is now: the page
     * sends each picture's place with the swipe speed (px per ms, measured at "at", Date.now() time),
     * and its messages arrive a frame or two late. A picture never runs on more than 80 ms past a
     * message, and stops at the page's last place.
     */
    private final Choreographer.FrameCallback follow = new Choreographer.FrameCallback() {
        @Override
        public void doFrame(long frameTimeNanos) {
            if (container == null) return;
            WebView webView = getBridge().getWebView();
            float density = webView.getResources().getDisplayMetrics().density;
            long now = System.currentTimeMillis();
            for (Slot s : slots.values()) {
                if (s.vy != 0 && s.view.getVisibility() == View.VISIBLE) s.view.setY(webView.getY() + s.placedY(now) * density);
            }
            Choreographer.getInstance().postFrameCallback(this);
        }
    };

    /** The layer the pictures live in: under the web view, in the same parent, so the page draws on top. */
    private void setUpContainer() {
        if (container != null) return;
        WebView webView = getBridge().getWebView();
        ViewGroup parent = (ViewGroup) webView.getParent();
        container = new FrameLayout(getContext());
        container.setClickable(false);
        container.setFocusable(false);
        container.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        // Black behind the reels, as on iPhone: while swiping, the pictures follow the page a frame or
        // two late, and the thin edge that shows must be black, not the app's orange window colour.
        container.setBackgroundColor(Color.BLACK);
        Choreographer.getInstance().postFrameCallback(follow);
        parent.addView(container, 0, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    private void seeThrough() {
        getBridge().getWebView().setBackgroundColor(Color.TRANSPARENT);
    }

    private void onMain(Runnable r) {
        main.post(r);
    }

    private Slot slot(PluginCall call) {
        String id = call.getString("slot");
        return id == null ? null : slots.get(id);
    }

    @PluginMethod
    public void load(PluginCall call) {
        String id = call.getString("slot");
        String url = call.getString("url");
        if (id == null || url == null) {
            call.reject("slot and url are needed");
            return;
        }
        boolean muted = Boolean.TRUE.equals(call.getBoolean("muted", true));
        boolean loop = Boolean.TRUE.equals(call.getBoolean("loop", true));
        boolean preload = Boolean.TRUE.equals(call.getBoolean("preload", true));
        onMain(() -> {
            setUpContainer();
            Slot old = slots.remove(id);
            if (old != null) old.destroy();
            Slot s = new Slot(id, url, muted, loop);
            slots.put(id, s);
            container.addView(s.view, new FrameLayout.LayoutParams(1, 1));
            if (preload) s.prepare();
            if (!ticking) {
                ticking = true;
                main.post(tick);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void preload(PluginCall call) {
        onMain(() -> {
            Slot s = slot(call);
            if (s != null) s.prepare();
            call.resolve();
        });
    }

    @PluginMethod
    public void play(PluginCall call) {
        onMain(() -> {
            Slot s = slot(call);
            if (s != null) s.play();
            call.resolve();
        });
    }

    @PluginMethod
    public void pause(PluginCall call) {
        onMain(() -> {
            Slot s = slot(call);
            if (s != null) s.pause();
            call.resolve();
        });
    }

    @PluginMethod
    public void seek(PluginCall call) {
        double t = call.getDouble("t", 0.0);
        onMain(() -> {
            Slot s = slot(call);
            if (s != null) s.player.seekTo((long) (t * 1000));
            call.resolve();
        });
    }

    @PluginMethod
    public void setMuted(PluginCall call) {
        boolean muted = Boolean.TRUE.equals(call.getBoolean("muted", true));
        onMain(() -> {
            Slot s = slot(call);
            if (s != null) s.player.setVolume(muted ? 0f : 1f);
            call.resolve();
        });
    }

    @PluginMethod
    public void setRate(PluginCall call) {
        float rate = call.getFloat("rate", 1f);
        onMain(() -> {
            Slot s = slot(call);
            if (s != null) s.player.setPlaybackParameters(new PlaybackParameters(rate));
            call.resolve();
        });
    }

    /** Where each picture goes, in the page's CSS pixels, every frame that changed. */
    @PluginMethod
    public void layout(PluginCall call) {
        JSArray items = call.getArray("items");
        onMain(() -> {
            if (container == null || items == null) {
                call.resolve();
                return;
            }
            WebView webView = getBridge().getWebView();
            float density = webView.getResources().getDisplayMetrics().density;
            boolean anyVisible = false;
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item == null) continue;
                Slot s = slots.get(item.optString("slot"));
                if (s == null) continue;
                int w = Math.max(1, Math.round((float) item.optDouble("w", 0) * density));
                int h = Math.max(1, Math.round((float) item.optDouble("h", 0) * density));
                ViewGroup.LayoutParams lp = s.view.getLayoutParams();
                if (lp.width != w || lp.height != h) {
                    lp.width = w;
                    lp.height = h;
                    s.view.setLayoutParams(lp);
                    s.boxW = w;
                    s.boxH = h;
                    s.fit();
                }
                s.view.setX(webView.getX() + (float) item.optDouble("x", 0) * density);
                s.baseY = (float) item.optDouble("y", 0);
                s.vy = (float) item.optDouble("vy", 0);
                s.at = item.optLong("at", 0);
                s.view.setY(webView.getY() + s.placedY(System.currentTimeMillis()) * density);
                boolean visible = item.optBoolean("visible", false);
                s.view.setVisibility(visible ? View.VISIBLE : View.INVISIBLE);
                if (visible) s.lastUse = android.os.SystemClock.uptimeMillis();
                anyVisible |= visible;
            }
            if (anyVisible) seeThrough();
            call.resolve();
        });
    }

    @PluginMethod
    public void unload(PluginCall call) {
        onMain(() -> {
            String id = call.getString("slot");
            Slot s = id == null ? null : slots.remove(id);
            if (s != null) s.destroy();
            call.resolve();
        });
    }

    /** Back from another app: the reel that was playing continues by itself. */
    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        onMain(() -> {
            for (Slot s : slots.values()) s.resumeIfWanted();
        });
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        onMain(() -> {
            for (Slot s : slots.values()) s.player.pause();
        });
    }

    @Override
    protected void handleOnDestroy() {
        onMain(() -> {
            Choreographer.getInstance().removeFrameCallback(follow);
            for (Slot s : slots.values()) s.destroy();
            slots.clear();
        });
        super.handleOnDestroy();
    }

    /** Before preparing another reel: release the least recently used ones that aren't playing. */
    private void makeRoom(Slot keep) {
        while (true) {
            int prepared = 0;
            Slot oldest = null;
            for (Slot s : slots.values()) {
                if (!s.prepared) continue;
                prepared++;
                if (s != keep && !s.wantsPlay && (oldest == null || s.lastUse < oldest.lastUse)) oldest = s;
            }
            if (prepared < MAX_PREPARED || oldest == null) return;
            oldest.release();
        }
    }

    /** One reel: its player, picture and state reports. */
    private class Slot implements Player.Listener {
        final String id;
        final String url;
        final ExoPlayer player;
        final TextureView view;
        boolean prepared = false;
        long lastUse = 0;
        /** Where the page last put the picture (CSS px), its swipe speed (px per ms) and when. */
        float baseY = 0;
        float vy = 0;
        long at = 0;

        /** Where the picture is at "now" (ms, Date time): moved on by the swipe speed, at most 80 ms. */
        float placedY(long now) {
            if (vy == 0 || at == 0) return baseY;
            long elapsed = Math.min(Math.max(now - at, 0), 80);
            return baseY + vy * elapsed;
        }
        boolean wantsPlay = false;
        boolean frameShown = false;
        String error = "";
        int videoW = 0;
        int videoH = 0;
        int boxW = 1;
        int boxH = 1;
        String lastSent = "";

        Slot(String id, String url, boolean muted, boolean loop) {
            this.id = id;
            this.url = url;
            Context ctx = getContext();
            // Start as soon as half a second is in, keep up to 15 s ahead.
            DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
                .setBufferDurationsMs(2_500, 15_000, 500, 1_000)
                .setPrioritizeTimeOverSizeThresholds(true)
                .build();
            CacheDataSource.Factory data = new CacheDataSource.Factory()
                .setCache(cache(ctx))
                .setUpstreamDataSourceFactory(new DefaultHttpDataSource.Factory().setAllowCrossProtocolRedirects(true))
                .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR);
            player = new ExoPlayer.Builder(ctx)
                .setLoadControl(loadControl)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(data))
                .build();
            player.setAudioAttributes(
                new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(),
                false
            );
            player.setVolume(muted ? 0f : 1f);
            player.setRepeatMode(loop ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF);
            player.setPlayWhenReady(false);
            player.addListener(this);
            view = new TextureView(ctx);
            view.setOpaque(false);
            view.setVisibility(View.INVISIBLE);
            view.setSurfaceTextureListener(new TextureView.SurfaceTextureListener() {
                @Override
                public void onSurfaceTextureAvailable(@NonNull SurfaceTexture st, int w, int h) {
                    fit();
                }

                @Override
                public void onSurfaceTextureSizeChanged(@NonNull SurfaceTexture st, int w, int h) {
                    fit();
                }

                @Override
                public boolean onSurfaceTextureDestroyed(@NonNull SurfaceTexture st) {
                    return true;
                }

                @Override
                public void onSurfaceTextureUpdated(@NonNull SurfaceTexture st) {}
            });
            player.setVideoTextureView(view);
        }

        void prepare() {
            lastUse = android.os.SystemClock.uptimeMillis();
            if (prepared) return;
            makeRoom(this);
            prepared = true;
            player.setMediaItem(MediaItem.fromUri(url));
            player.prepare();
        }

        /** Gives back the decoder (stays in memory as a slot; loads again from the cache when needed). */
        void release() {
            if (!prepared) return;
            prepared = false;
            wantsPlay = false;
            frameShown = false;
            player.stop();
            player.clearMediaItems();
            send();
        }

        void play() {
            prepare();
            wantsPlay = true;
            player.play();
            send();
        }

        void resumeIfWanted() {
            if (wantsPlay && !player.isPlaying()) player.play();
        }

        void pause() {
            wantsPlay = false;
            player.pause();
            send();
        }

        /** Fills the box like CSS object-fit: cover (centred, cropped). */
        void fit() {
            if (videoW <= 0 || videoH <= 0 || boxW <= 1 || boxH <= 1) return;
            float scale = Math.max((float) boxW / videoW, (float) boxH / videoH);
            float sx = videoW * scale / boxW;
            float sy = videoH * scale / boxH;
            Matrix m = new Matrix();
            m.setScale(sx, sy, boxW / 2f, boxH / 2f);
            view.setTransform(m);
        }

        @Override
        public void onVideoSizeChanged(@NonNull VideoSize size) {
            if (size.width > 0 && size.height > 0) {
                videoW = Math.round(size.width * size.pixelWidthHeightRatio);
                videoH = size.height;
                fit();
            }
            send();
        }

        @Override
        public void onRenderedFirstFrame() {
            frameShown = true;
            send();
        }

        @Override
        public void onPlaybackStateChanged(int state) {
            send();
        }

        @Override
        public void onIsPlayingChanged(boolean isPlaying) {
            send();
        }

        @Override
        public void onPlayerError(@NonNull PlaybackException e) {
            error = e.getErrorCodeName();
            send();
        }

        void send() {
            long dur = player.getDuration();
            JSObject s = new JSObject();
            s.put("slot", id);
            s.put("t", Math.round(player.getCurrentPosition() / 10.0) / 100.0);
            s.put("d", dur == C.TIME_UNSET ? 0 : dur / 1000.0);
            s.put("playing", player.isPlaying());
            s.put("waiting", wantsPlay && player.getPlaybackState() == Player.STATE_BUFFERING);
            s.put("buffered", Math.round(player.getBufferedPosition() / 100.0) / 10.0);
            s.put("ready", player.getPlaybackState() == Player.STATE_READY || player.getPlaybackState() == Player.STATE_BUFFERING && frameShown);
            s.put("frame", frameShown);
            s.put("h", Math.min(videoW, videoH));
            s.put("error", error);
            String key = s.toString();
            if (key.equals(lastSent)) return;
            lastSent = key;
            notifyListeners("state", s);
        }

        void destroy() {
            player.removeListener(this);
            player.clearVideoTextureView(view);
            player.release();
            if (view.getParent() != null) ((ViewGroup) view.getParent()).removeView(view);
        }
    }
}
