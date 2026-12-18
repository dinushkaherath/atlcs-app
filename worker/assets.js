export function serveAsset() {
  return new Response('Static assets are unavailable.',{status:503});
}
