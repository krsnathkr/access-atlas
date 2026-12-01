import { createServer, type Server } from 'node:http';
import { gzipSync } from 'node:zlib';

export interface FixtureServer {
  baseUrl: string;
  server: Server;
  setPreviewVariant(variant: 'original' | 'missing' | 'hidden' | 'ambiguous'): void;
  close(): Promise<void>;
}

const siteXml = (base: string) => `<?xml version="1.0"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${base}/pages/good</loc></url>
  <url><loc>${base}/pages/bad?campaign=a&amp;mode=full#section</loc></url>
  <url><loc>${base}/pages/bad?campaign=a&amp;mode=full</loc></url>
  <url><loc>${base}/pages/good#another-section</loc></url>
  <url><loc>http://192.168.1.1/private-target</loc></url>
</urlset>`;

export async function startFixtureServer(): Promise<FixtureServer> {
  let previewVariant: Parameters<FixtureServer['setPreviewVariant']>[0] = 'original';
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const send = (status: number, body: string, type = 'application/xml; charset=utf-8') => {
      res.writeHead(status, { 'content-type': type });
      res.end(body);
    };

    if (url.pathname === '/maps/site.xml') return send(200, siteXml(base));
    if (url.pathname === '/maps/index.xml') return send(200, `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${base}/maps/child.xml</loc></sitemap><sitemap><loc>${base}/maps/child.xml</loc></sitemap><sitemap><loc>${base}/maps/index.xml</loc></sitemap></sitemapindex>`);
    if (url.pathname === '/maps/child.xml') return send(200, `<?xml version="1.0"?><urlset><url><loc>${base}/pages/good?from=child</loc></url></urlset>`);
    if (url.pathname === '/maps/broken.xml') return send(200, `<?xml version="1.0"?><sitemapindex><sitemap><loc>${base}/maps/missing.xml</loc></sitemap></sitemapindex>`);
    if (url.pathname === '/maps/malformed.xml') return send(200, '<urlset><url><loc>not closed');
    if (url.pathname === '/maps/dtd.xml') return send(200, `<!DOCTYPE urlset [<!ENTITY leak SYSTEM "file:///etc/passwd">]><urlset><url><loc>&leak;</loc></url></urlset>`);
    if (url.pathname === '/maps/gzip.xml.gz') {
      const body = gzipSync(siteXml(base));
      res.writeHead(200, { 'content-type': 'application/gzip', 'content-encoding': 'gzip' });
      return res.end(body);
    }
    if (url.pathname === '/pages/good') return send(200, `<!doctype html><html lang="en"><head><title>Good sample</title></head><body><main><h1>Sample page</h1><p>Readable text.</p><a href="/pages/bad">Read more about the sample</a><img src="/pixel.png" alt="A sample illustration"></main></body></html>`, 'text/html; charset=utf-8');
    if (url.pathname === '/pages/bad') return send(200, `<!doctype html><html><head><title></title></head><body><div onclick="void(0)">Click here</div><img src="/missing.png"><form><input type="text"><button></button></form></body></html>`, 'text/html; charset=utf-8');
    if (url.pathname === '/pages/dynamic') return send(200, `<!doctype html><html lang="en"><head><title>Dynamic fixture</title></head><body><main><h1>Before update</h1><div id="late"></div><script>setTimeout(()=>document.querySelector('#late').innerHTML='<button>Late button</button>',450)</script></main></body></html>`, 'text/html; charset=utf-8');
    if (url.pathname === '/pages/iframe') return send(200, `<!doctype html><html lang="en"><head><title>Frame fixture</title></head><body><main><h1>Frame test</h1><iframe title="Example content" src="/pages/frame-content"></iframe></main></body></html>`, 'text/html; charset=utf-8');
    if (url.pathname === '/pages/preview') {
      const control = `<button id="preview-button" style="width:44px;height:44px;${previewVariant === 'hidden' ? 'display:none' : ''}"></button>`;
      const controls = previewVariant === 'missing' ? '' : previewVariant === 'ambiguous' ? control + control : control;
      const contrastExamples = `<p id="unmeasured-text" style="color:#777;background:linear-gradient(90deg,#fff,#000)">Text over a gradient</p><p id="low-contrast-text" style="color:#bbb;background:#fff">Measurably low contrast</p>`;
      return send(200, `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title></title></head><body><main><h1>Preview fixture</h1>${contrastExamples}<div style="height:2200px"></div>${controls}<iframe title="Preview frame" src="/pages/preview-frame"></iframe></main></body></html>`, 'text/html');
    }
    if (url.pathname === '/pages/preview-frame') return send(200, '<!doctype html><html lang="en"><title>Inside the preview frame</title><main><button id="frame-button" style="width:44px;height:44px"></button></main></html>', 'text/html');
    if (url.pathname === '/pages/frame-content') return send(200, '<!doctype html><html><body><img src="x"></body></html>', 'text/html; charset=utf-8');
    if (url.pathname === '/pages/lazy-frame') return send(200, '<!doctype html><html lang="en"><title>Lazy frame</title><main><h1>Lazy frame</h1><div style="height:9000px"></div><iframe title="Example" loading="lazy" src="/pages/lazy-frame-content"></iframe></main></html>', 'text/html');
    if (url.pathname === '/pages/lazy-frame-content') return send(200, '<!doctype html><html lang="en"><title>Frame content</title><main><button></button></main></html>', 'text/html');
    if (url.pathname === '/pages/snap-cookie-match') {
      const presentation = url.searchParams.has('visible') ? '' : ' aria-hidden="true" role="presentation" style="display:none"';
      const uuid = '00000000-0000-0000-0000-000000000000';
      const identifiers = `u_scsid=${uuid}&amp;u_sclid=${uuid}`;
      let source = `https://tr.snapchat.com/cm/i?pid=${uuid}&amp;${identifiers}`;
      if (url.searchParams.has('partner')) {
        source = `https://tr.snapchat.com/cm/s?bt=00000000&amp;pnid=000&amp;cb=1796064656855&amp;${identifiers}`;
      }
      if (url.searchParams.has('partner-cookie')) {
        source = `https://tr.snapchat.com/cm/p?rand=1796064656855&amp;pnid=000&amp;pcid=${uuid}`;
      }
      return send(200, `<!doctype html><html lang="en"><title>Frame fixture</title><main><h1>Frame fixture</h1><button></button><iframe title="Example"${presentation} src="${source}"></iframe></main></html>`, 'text/html');
    }
    if (url.pathname === '/pages/snap-page-view') {
      const uuid = '00000000-0000-0000-0000-000000000000';
      const target = 'https://tr.snapchat.com/p?pid=' + uuid + '&ev=PAGE_VIEW';
      const request = url.searchParams.has('document')
        ? `<iframe title="Example content" src="${target.replaceAll('&', '&amp;')}"></iframe>`
        : `<script>new Image(1, 1).src = ${JSON.stringify(url.searchParams.has('duplicate') ? target + '&ev=PAGE_VIEW' : target)};</script>`;
      return send(200, `<!doctype html><html lang="en"><title>Page view fixture</title><main><h1>Page view fixture</h1><button></button>${request}</main></html>`, 'text/html');
    }
    if (url.pathname === '/pages/google-page-view') {
      const event = url.searchParams.has('unknown') ? 'unknown' : 'page_view';
      const target = 'https://analytics.google.com/g/collect?v=2&tid=G-FIXTURE&en=' + event;
      const script = `fetch(${JSON.stringify(target)}, { method: 'POST', mode: 'no-cors', keepalive: true }).catch(() => {});`;
      return send(200, `<!doctype html><html lang="en"><title>Page view fixture</title><main><h1>Page view fixture</h1><button></button><script>${script}</script></main></html>`, 'text/html');
    }
    if (url.pathname === '/pages/missing-frame') return send(200, '<!doctype html><html lang="en"><title>Missing frame</title><main><h1>Missing frame</h1><iframe title="Example" src="/pages/not-found"></iframe></main></html>', 'text/html');
    if (url.pathname === '/pages/svg-object') return send(200, '<!doctype html><html lang="en"><title>Embedded SVG</title><main><h1>Embedded SVG</h1><object id="badge" title="Badge" type="image/svg+xml" data="/fixtures/badge.svg" width="160" height="90"></object></main>', 'text/html');
    if (url.pathname === '/fixtures/badge.svg') return send(200, '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><a id="unnamed-svg-link" href="/pages/good"><rect x="5" y="5" width="70" height="45" fill="blue"/></a></svg>', 'image/svg+xml');
    if (url.pathname === '/pages/slow-frame') return send(200, `<!doctype html><html lang="en"><title>Slow frame</title><main><h1>Slow frame</h1></main><script>
      addEventListener('DOMContentLoaded', () => setTimeout(() => {
        const frame = document.createElement('iframe');
        frame.title = 'Slow form';
        frame.src = '/pages/slow-frame-content';
        document.querySelector('main').append(frame);
      }, 0));
    </script>`, 'text/html');
    if (url.pathname === '/pages/slow-frame-content') return send(200, '<!doctype html><html lang="en"><title>Slow form</title><script defer src="/slow-frame-script.js"></script><main><button id="delayed-button"></button></main>', 'text/html');
    if (url.pathname === '/slow-frame-script.js') {
      setTimeout(() => send(200, '/* Frame scripts have finished. */', 'text/javascript'), 1200);
      return;
    }
    if (url.pathname === '/pages/vimeo-frame') {
      const lazy = url.searchParams.has('lazy');
      return send(200, `<!doctype html><html lang="en"><title>Vimeo embed</title><main><h1>Embedded video</h1><button></button>${lazy ? '<div style="height:9000px"></div>' : ''}<iframe title="Example video"${lazy ? ' loading="lazy"' : ''} src="https://player.vimeo.com/video/123"></iframe></main></html>`, 'text/html');
    }
    if (url.pathname === '/pages/redirect-to-vimeo') {
      res.writeHead(302, { location: 'https://player.vimeo.com/video/123' });
      return res.end();
    }
    if (url.pathname === '/pages/redirect-to-reserved') {
      res.writeHead(302, { location: 'https://192.0.2.1/' });
      return res.end();
    }
    if (url.pathname === '/pages/beacon-failure') return send(200, '<!doctype html><html lang="en"><title>Beacon failure</title><main><h1>Page with a beacon</h1></main><script>navigator.sendBeacon("/missing-beacon", "event")</script></html>', 'text/html');
    if (url.pathname === '/pages/redirect') { res.writeHead(302, { location: '/pages/good' }); return res.end(); }
    if (url.pathname === '/pages/document.pdf') return send(200, '%PDF-1.4\n% fixture\n', 'application/pdf');
    if (url.pathname === '/pages/not-found') return send(404, '<h1>Not found</h1>', 'text/html');
    if (url.pathname === '/pages/not-found-redirect') {
      const redirect = "location.replace('/pages/lazy-frame-content')";
      const script = url.searchParams.has('immediate') ? redirect : `addEventListener('DOMContentLoaded', () => setTimeout(() => ${redirect}, 120))`;
      return send(404, `<!doctype html><title>Moved</title><script>${script}</script><h1>Moved</h1>`, 'text/html');
    }
    if (url.pathname === '/pages/not-found-retry') {
      res.setHeader('Retry-After', '1');
      return send(404, 'Temporarily missing', 'text/plain');
    }
    if (url.pathname === '/pages/rate-limited') return send(429, 'slow down', 'text/plain');
    if (url.pathname === '/pages/heading-style') {
      const stylesheet = new URL('/fixture.css', base);
      stylesheet.hostname = 'localhost';
      if (url.searchParams.has('broken')) stylesheet.pathname = '/missing.css';
      const authorRequest = url.searchParams.has('appRequest') ? '<script>fetch("/needed-content.json")</script>' : '';
      return send(200, `<!doctype html><html lang="en"><title>Stylesheet fixture</title><link rel="stylesheet" href="${stylesheet}"><main><h1>Style sample</h1><button></button><audio src="/fixture.wav" autoplay></audio></main>${authorRequest}`, 'text/html');
    }
    if (url.pathname === '/fixture.css') return send(200, 'h1 { color: rgb(32, 32, 32); }', 'text/css');
    if (url.pathname === '/fixture.wav') {
      const audio = Buffer.alloc(8000 + 44, 128);
      audio.write('RIFF', 0);
      audio.writeUInt32LE(audio.length - 8, 4);
      audio.write('WAVEfmt ', 8);
      audio.writeUInt32LE(16, 16);
      audio.writeUInt16LE(1, 20);
      audio.writeUInt16LE(1, 22);
      audio.writeUInt32LE(8000, 24);
      audio.writeUInt32LE(8000, 28);
      audio.writeUInt16LE(1, 32);
      audio.writeUInt16LE(8, 34);
      audio.write('data', 36);
      audio.writeUInt32LE(audio.length - 44, 40);
      res.writeHead(200, { 'content-type': 'audio/wav' });
      return res.end(audio);
    }
    if (url.pathname === '/pages/access-challenge') {
      res.writeHead(403, { 'content-type': 'text/html', 'cf-mitigated': 'challenge' });
      return res.end('<title>Just a moment...</title><main>Browser access challenge</main>');
    }
    return send(404, 'not found', 'text/plain');
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    baseUrl,
    server,
    setPreviewVariant: variant => { previewVariant = variant; },
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}
