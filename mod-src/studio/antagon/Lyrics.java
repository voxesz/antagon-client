package studio.antagon;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.File;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Properties;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Synced lyrics from LRCLIB for the track the in-game radio is playing. */
final class Lyrics {
    static final class Line {
        final double at;
        final String text;

        Line(double at, String text) {
            this.at = at;
            this.text = text;
        }
    }

    private static final Pattern TIME = Pattern.compile("\\[(\\d+):(\\d+(?:\\.\\d+)?)\\]");
    private static final File CACHE = new File("antagon-lyrics-cache");
    private static final ExecutorService fetcher =
            Executors.newSingleThreadExecutor(
                    r -> {
                        Thread t = new Thread(r, "Antagon lyrics");
                        t.setDaemon(true);
                        return t;
                    });
    /**
     * Track id = LRCLIB id and seconds to shift it, measured against the audio by
     * scripts/lyrics-sync.py (the radio's files often open with an ad). Empty = no lyrics.
     */
    private static final Properties PINNED = new Properties();

    static {
        try (InputStream in = Lyrics.class.getResourceAsStream("/antagon-lyrics.properties")) {
            if (in != null) PINNED.load(in);
        } catch (Exception ignored) {
        }
    }

    private static volatile String key = "";
    private static volatile List<Line> lines = Collections.emptyList();

    /** Lines for this track (empty until downloaded); a new track starts one fetch. */
    static List<Line> forTrack(RadioCatalog.Track track) {
        String k = track.id;
        if (!k.equals(key)) {
            key = k;
            lines = Collections.emptyList();
            fetcher.execute(
                    () -> {
                        List<Line> found = load(track);
                        if (k.equals(key)) lines = found;
                    });
        }
        return lines;
    }

    /** Index of the line being sung at this position, or -1 before the first one. */
    static int index(List<Line> lines, double position) {
        int low = 0, high = lines.size() - 1, found = -1;
        while (low <= high) {
            int middle = (low + high) >>> 1;
            if (lines.get(middle).at <= position) {
                found = middle;
                low = middle + 1;
            } else high = middle - 1;
        }
        return found;
    }

    /** LRC text to timed lines; a line may carry several timestamps, empty text ends a line. */
    static List<Line> parse(String lrc) {
        List<Line> out = new ArrayList<Line>();
        for (String raw : lrc.split("\r?\n")) {
            Matcher m = TIME.matcher(raw);
            List<Double> times = new ArrayList<Double>();
            int end = 0;
            while (m.find() && m.start() == end) {
                times.add(Integer.parseInt(m.group(1)) * 60 + Double.parseDouble(m.group(2)));
                end = m.end();
            }
            String text = raw.substring(end).trim();
            for (double at : times) out.add(new Line(at, text));
        }
        Collections.sort(out, (a, b) -> Double.compare(a.at, b.at));
        return out;
    }

    /** "Rap do Sharingan (Nerd Hits)" by "7 Minutoz, Anny" is listed as "Rap do Sharingan" by "7 Minutoz". */
    static String searchTitle(String title) {
        return title.replaceAll("\\s*[(\\[][^)\\]]*[)\\]]", "").trim();
    }

    private static List<Line> load(RadioCatalog.Track track) {
        String pin = PINNED.getProperty(track.id);
        if (pin != null && pin.trim().isEmpty()) return Collections.emptyList();
        String[] pinned = pin == null ? null : pin.trim().split("\\s+");
        String name = searchTitle(track.title), who = track.artist.split(",")[0].trim();
        double duration = track.duration / 1000d;
        try {
            File cached =
                    new File(
                            CACHE,
                            sha1(pinned != null ? "lrclib " + pinned[0] : name + "\n" + who + "\n" + Math.round(duration))
                                    + ".lrc");
            String lrc;
            if (cached.isFile())
                lrc = new String(Files.readAllBytes(cached.toPath()), StandardCharsets.UTF_8);
            else {
                lrc = pinned != null ? byId(pinned[0]) : search(name, who, duration);
                CACHE.mkdirs();
                Files.write(cached.toPath(), lrc.getBytes(StandardCharsets.UTF_8));
            }
            return shift(parse(lrc), pinned != null ? Double.parseDouble(pinned[1]) : 0);
        } catch (Exception e) {
            // Offline or LRCLIB down: nothing is cached, so the next play of the track tries again.
            return Collections.emptyList();
        }
    }

    static List<Line> shift(List<Line> lines, double seconds) {
        List<Line> out = new ArrayList<Line>(lines.size());
        for (Line line : lines) out.add(new Line(line.at + seconds, line.text));
        return out;
    }

    private static String byId(String id) throws Exception {
        JsonElement synced =
                new JsonParser().parse(get("https://lrclib.net/api/get/" + id)).getAsJsonObject().get("syncedLyrics");
        return synced == null || synced.isJsonNull() ? "" : synced.getAsString();
    }

    /** Tracks added after the last sync: the synced entry closest in length, unshifted. */
    private static String search(String name, String who, double duration) throws Exception {
        String lrc = "";
        double best = Double.MAX_VALUE;
        // LRCLIB is crowd-sourced: some entries are junk like "letras.com", so a match needs real lines.
        for (JsonElement e :
                new JsonParser()
                        .parse(
                                get(
                                        "https://lrclib.net/api/search?track_name="
                                                + URLEncoder.encode(name, "UTF-8")
                                                + "&artist_name="
                                                + URLEncoder.encode(who, "UTF-8")))
                        .getAsJsonArray()) {
            JsonObject o = e.getAsJsonObject();
            JsonElement synced = o.get("syncedLyrics"), length = o.get("duration");
            if (synced == null || synced.isJsonNull()) continue;
            double gap =
                    duration > 0 && length != null && !length.isJsonNull()
                            ? Math.abs(length.getAsDouble() - duration)
                            : 0;
            if (gap < best && sungLines(parse(synced.getAsString())) >= 4) {
                best = gap;
                lrc = synced.getAsString();
            }
        }
        // A live or remixed recording has other timings: showing it out of sync is worse than nothing.
        return best > 8 ? "" : lrc;
    }

    static int sungLines(List<Line> lines) {
        int count = 0;
        for (Line line : lines) if (!line.text.isEmpty()) count++;
        return count;
    }

    private static String get(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(7000);
        c.setReadTimeout(10000);
        c.setRequestProperty("User-Agent", "Antagon Client (https://github.com/voxesz/antagon-client)");
        if (c.getResponseCode() != 200) throw new IllegalStateException("LRCLIB " + c.getResponseCode());
        try (InputStream in = c.getInputStream()) {
            return new String(RadioCatalog.read(in, 4 << 20), StandardCharsets.UTF_8);
        }
    }

    private static String sha1(String text) throws Exception {
        StringBuilder out = new StringBuilder();
        for (byte b : MessageDigest.getInstance("SHA-1").digest(text.getBytes(StandardCharsets.UTF_8)))
            out.append(String.format("%02x", b));
        return out.toString();
    }

    private Lyrics() {}
}
