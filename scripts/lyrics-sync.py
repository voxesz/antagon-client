#!/usr/bin/env python3
"""Pins every radio track to one LRCLIB entry and measures how far the radio's file is shifted from
it (YouTube rips carry ad intros, so official timings run early). Run it again after new tracks are
uploaded; it writes mod-src/resources/antagon-lyrics.properties.

Needs ffmpeg and whisper-cli. Usage: python3 scripts/lyrics-sync.py [work-dir] [whisper-model]
"""
import json, os, re, subprocess, sys, unicodedata, urllib.parse, urllib.request
from collections import Counter

ROOT = 'https://pnlemlqvuqftantunwcw.supabase.co'
KEY = 'sb_publishable_cavp7w5y09iRpEOq5F3x5Q_GE4Uwz-X'
UA = 'Antagon Client (https://github.com/voxesz/antagon-client)'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mod-src', 'resources', 'antagon-lyrics.properties')
WORK = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else 'lyrics-sync-work')
MODEL = sys.argv[2] if len(sys.argv) > 2 else os.path.expanduser('~/.cache/whisper-cpp/ggml-large-v3-turbo-q5_0.bin')
GAME_CACHE = os.path.expanduser('~/Library/Application Support/Antagon Client/minecraft/antagon-radio-cache')


def fetch(url, data=None, headers=None):
    request = urllib.request.Request(url, data=data, headers={'User-Agent': UA, **(headers or {})})
    with urllib.request.urlopen(request, timeout=60) as response:
        return response.read()


def words(text):
    text = ''.join(c for c in unicodedata.normalize('NFKD', text.lower()) if not unicodedata.combining(c))
    return re.findall(r'[a-z0-9]+', text)


def lrc_lines(lrc):
    out = []
    for raw in lrc.splitlines():
        stamps = re.findall(r'\[(\d+):(\d+(?:\.\d+)?)\]', raw)
        text = re.sub(r'^(\[\d+:\d+(?:\.\d+)?\])+', '', raw).strip()
        out += [(int(m) * 60 + float(s), text) for m, s in stamps if text]
    return sorted(out)


def heard(track):
    """Every word whisper hears, with its start in seconds."""
    base = os.path.join(WORK, track['id'])
    if not os.path.exists(base + '.json'):
        audio = os.path.join(GAME_CACHE, track['mediaKey'][7:])
        if not os.path.exists(audio):
            audio = base + os.path.splitext(track['mediaKey'])[1]
            if not os.path.exists(audio):
                open(audio, 'wb').write(fetch(ROOT + '/storage/v1/object/public/radio-media/' + track['mediaKey']))
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', audio, '-ar', '16000', '-ac', '1', base + '.wav'], check=True)
        subprocess.run(['whisper-cli', '-m', MODEL, '-l', 'pt', '-ml', '1', '-sow', '-bs', '1', '-bo', '1', '-mc', '0', '-t', '8',
                        '-oj', '-of', base, '-f', base + '.wav'],
                       check=True, capture_output=True)
        os.remove(base + '.wav')
    out = []
    for segment in json.load(open(base + '.json'))['transcription']:
        out += [(segment['offsets']['from'] / 1000, w) for w in words(segment['text'])]
    return out


def shift(lines, sung):
    """Seconds to add to the LRC so it matches the audio, and how many lines agree on it."""
    starts = {}
    for j, (_, w) in enumerate(sung):
        starts.setdefault(w, []).append(j)
    votes = []
    for at, text in lines:
        first = words(text)[:2]
        if len(first) < 2:
            continue
        votes += [sung[j][0] - at for j in starts.get(first[0], []) if j + 1 < len(sung) and sung[j + 1][1] == first[1]]
    if not votes:
        return 0, 0, 0
    mode = Counter(round(v * 2) / 2 for v in votes).most_common(1)[0][0]
    near = sorted(v for v in votes if abs(v - mode) <= .75)
    # Same offset early and late in the song, or it is another recording, not a shifted one.
    half = len(near) // 2
    drift = abs(sum(near[half:]) / max(1, len(near) - half) - sum(near[:half]) / max(1, half)) if half else 0
    return round(near[len(near) // 2], 2), len(near), round(drift, 2)


def main():
    os.makedirs(WORK, exist_ok=True)
    catalog = json.loads(fetch(ROOT + '/rest/v1/rpc/radio_catalog', b'{}', {
        'apikey': KEY, 'Authorization': 'Bearer ' + KEY, 'Content-Type': 'application/json'}))
    result = []
    for track in catalog['tracks']:
        name = re.sub(r'\s*[(\[][^)\]]*[)\]]', '', track['title']).strip()
        who = track['artist'].split(',')[0].strip()
        query = urllib.parse.urlencode({'track_name': name, 'artist_name': who})
        found = [o for o in json.loads(fetch('https://lrclib.net/api/search?' + query))
                 if o.get('syncedLyrics') and len(lrc_lines(o['syncedLyrics'])) >= 4]
        best = None
        if found:
            sung = heard(track)
            for o in found:
                lines = lrc_lines(o['syncedLyrics'])
                offset, agree, drift = shift(lines, sung)
                score = (agree / len(lines), -abs((o.get('duration') or 0) - track['durationMs'] / 1000))
                if drift <= 1 and (best is None or score > best[0]):
                    best = (score, o['id'], offset, agree, len(lines))
        # Fast rap loses words in whisper, so a few exact two-word hits at one offset are enough;
        # below that, no lyrics beats lyrics out of sync.
        ok = best is not None and best[3] >= 8 and best[0][0] >= .15
        result.append((track['id'], f'{best[1]} {best[2]}' if ok else ''))
        print(f"{'ok ' if ok else '-- '}{track['title'][:50]:50} "
              + (f'lrclib {best[1]} shift {best[2]:+.2f}s, {best[3]}/{best[4]} lines' if best else 'no synced lyrics'),
              flush=True)
    with open(OUT, 'w') as out:
        out.write('# track id = LRCLIB id and seconds to shift it; empty = no lyrics. scripts/lyrics-sync.py\n')
        out.writelines(f'{track}={value}\n' for track, value in result)
    print(f'{sum(1 for _, v in result if v)}/{len(result)} tracks with lyrics -> {OUT}')


if __name__ == '__main__':
    main()
