// Fixed-origin TCGplayer product image proxy (never an arbitrary URL proxy) that rejects generic CDN placeholders.

// The CDN returns these generic placeholder JPEGs with HTTP 200. Match the
// asset ETag rather than the product ID so real artwork added later still loads;
// update these signatures if the upstream placeholders change.
const PLACEHOLDER_ETAGS = new Set([
  '"8e77a93f9f621d4cae4ad7033654ae5f"', // Image Coming Soon (400x400)
  '"9695b6aef2482fcb8f5c71e1216f1504"', // Image Coming Soon (1000x1000)
  '"5f6532253d4be39c2f689e359d940d04"', // No Image Available (400x400)
  '"6d3f5d03db1b27540613f5178d437ee9"'  // No Image Available (1000x1000)
]);
const RESPONSE_HEADERS = {
  'X-Robots-Tag': 'noindex, nofollow',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'"
};
const failure = (status, extraHeaders = {}) => new Response('Card image unavailable', {
  status,
  headers: { ...RESPONSE_HEADERS, 'Cache-Control': 'no-store', ...extraHeaders }
});

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/card-image/')) return env.ASSETS.fetch(request);
    const match = /^\/card-image\/([1-9]\d{0,9})(-low)?\.jpg$/.exec(url.pathname);
    if (!match || url.search) return failure(404);
    if (!['GET', 'HEAD'].includes(request.method)) return failure(405, { Allow: 'GET, HEAD' });

    const head = request.method === 'HEAD';
    const cache = globalThis.caches?.default;
    try {
      const cached = await cache?.match(url.href).catch(() => null);
      if (cached) {
        if (!head) return cached;
        await cached.body?.cancel();
        return new Response(null, { headers: cached.headers });
      }
      const size = match[2] ? '400x400' : '1000x1000';
      // Skip upstream subrequest caching; store the constructed response in the edge cache only after validation.
      const upstream = await fetch(`https://tcgplayer-cdn.tcgplayer.com/product/${match[1]}_in_${size}.jpg`, {
        signal: AbortSignal.timeout(10000),
        redirect: 'manual',
        cache: 'no-store'
      });
      if (upstream.status !== 200 || !/^image\/jpeg(?:\s*;|$)/i.test(upstream.headers.get('Content-Type') || '')) {
        console.warn('Card image upstream response:', upstream.status, upstream.headers.get('Content-Type'));
        await upstream.body?.cancel();
        return failure(upstream.status === 404 ? 404 : 502);
      }
      if (PLACEHOLDER_ETAGS.has(upstream.headers.get('ETag')?.replace(/^W\//, ''))) {
        await upstream.body?.cancel();
        return failure(404);
      }
      if (head) await upstream.body?.cancel();
      const response = new Response(head ? null : upstream.body, {
        headers: { ...RESPONSE_HEADERS, 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' }
      });
      if (cache && ctx && !head) ctx.waitUntil(cache.put(url.href, response.clone()).catch(() => {}));
      return response;
    } catch (error) {
      console.warn('Card image fetch failed:', error.message);
      return failure(502);
    }
  }
};
