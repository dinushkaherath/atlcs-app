"""Playback speed regression checks in Chromium or WebKit."""
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
from urllib.request import urlopen
import wave

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]

def check(browser, base, audio):
    page = browser.new_page(viewport={'width': 390, 'height': 844})
    page.route(base + '/speed-fixture', lambda route: route.fulfill(
        content_type='text/html', body='<main id="media-stage"></main><aside id="mini"></aside>'))
    page.route(base + '/fixture.wav', lambda route: route.fulfill(
        content_type='audio/wav', body=audio))
    page.route('https://www.youtube.com/embed/**', lambda route: route.fulfill(body=''))
    page.goto(base + '/speed-fixture')
    page.evaluate("""async () => {
      const {createPlayer} = await import('/player.js');
      const {get} = await import('/ui.js');
      window.savedRate = () => get('playback-rate', 1);
      window.YT = {Player: class {
        constructor(iframe, {events}) {
          this.events = events;
          this.rate = 1;
          this.writes = 0;
          window.youtubeFixture = this;
          setTimeout(() => events.onReady(), 0);
        }
        getPlaybackRate() { return this.rate; }
        setPlaybackRate(rate) {
          this.writes++;
          this.rate = rate;
          this.events.onPlaybackRateChange({data:rate});
        }
        setVolume() {}
        getDuration() { return 120; }
        destroy() {}
      }};
      window.nativeItem = {id:'native', title:'Native', audio:'/fixture.wav', restricted:true};
      window.youtubeItem = {id:'youtube', title:'YouTube', video:'https://youtu.be/M7lc1UVf-VE'};
      window.playerFixture = createPlayer([nativeItem,youtubeItem], () => {});
      playerFixture.show(true);
      playerFixture.open(nativeItem);
    }""")
    speed = page.locator('[data-playback-rate]')
    page.wait_for_function("document.querySelector('audio').readyState >= 1")
    speed.select_option('1.5')
    page.evaluate("""() => {
      playerFixture.show(false);
      playerFixture.show(true);
      playerFixture.open({...nativeItem});
    }""")
    expect(speed).to_have_value('1.5')
    assert page.evaluate("document.querySelector('audio').playbackRate") == 1.5
    # A speed chosen by native controls must update the saved preference.
    page.evaluate("document.querySelector('audio').playbackRate = 1.75")
    expect(speed).to_have_value('1.75')
    assert page.evaluate("savedRate()") == 1.75
    page.evaluate("playerFixture.open(youtubeItem)")
    page.wait_for_function("window.youtubeFixture?.rate === 1.75")
    page.evaluate("youtubeFixture.setPlaybackRate(2)")
    expect(speed).to_have_value('2')
    assert page.evaluate("savedRate()") == 2
    writes = page.evaluate("youtubeFixture.writes")
    page.evaluate("""() => {
      playerFixture.show(false);
      playerFixture.show(true);
      playerFixture.open({...youtubeItem});
    }""")
    expect(speed).to_have_value('2')
    assert page.evaluate("youtubeFixture.writes") == writes
    page.evaluate("playerFixture.open(nativeItem)")
    page.wait_for_function("document.querySelector('audio').readyState >= 1")
    assert page.evaluate("document.querySelector('audio').playbackRate") == 2
    page.close()

def main():
    with tempfile.TemporaryDirectory(prefix='atlcs-speed-') as directory:
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = str(sock.getsockname()[1])
        base = 'http://127.0.0.1:' + port
        scratch = Path(directory)
        with wave.open(str(scratch / 'fixture.wav'), 'wb') as recording:
            recording.setnchannels(1)
            recording.setsampwidth(2)
            recording.setframerate(8000)
            recording.writeframes(bytes(8000 * 2 * 3))
        with (scratch / 'preview.log').open('w+') as log:
            process = subprocess.Popen(['npm', 'run', 'preview'], cwd=ROOT,
                env={**os.environ, 'ATLCS_PORT':port, 'ATLCS_PREVIEW_DB':str(scratch / 'preview.sqlite')},
                stdout=log, stderr=log)
            try:
                for _ in range(150):
                    try:
                        with urlopen(base + '/version.json', timeout=1):
                            break
                    except OSError:
                        time.sleep(.1)
                else:
                    log.seek(0)
                    raise RuntimeError(log.read())
                with sync_playwright() as playwright:
                    for engine in ('chromium', 'webkit'):
                        browser = getattr(playwright, engine).launch()
                        check(browser, base, (scratch / 'fixture.wav').read_bytes())
                        browser.close()
                        print(engine + ' playback speed passed')
            finally:
                process.terminate()
                process.wait(timeout=10)

if __name__ == '__main__':
    main()
