let sdkPromise;
// Load the AMap script on demand and handle success, errors and timeouts in one place.
export function loadAMap(config) {
  if (!config.enabled) return Promise.reject(new Error("not_configured"));
  // Reuse the loaded SDK or share the pending Promise so concurrent callers only insert one script.
  if (window.AMap?.Map) return Promise.resolve(window.AMap);
  if (sdkPromise) return sdkPromise;
  // Route map requests through our proxy so the server can add the security code.
  window._AMapSecurityConfig = { serviceHost: location.origin + config.service_host };
  sdkPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    const timer = setTimeout(() => finish(new Error("load_failed")), 15000);
    let done = false;
    function finish(error) {
      // The timeout, error and success callbacks can race. The done flag ensures only the first result takes effect.
      if (done) return;
      done = true;
      clearTimeout(timer);
      // Clear the cached Promise and remove the script on failure so the next click can retry.
      if (error) { sdkPromise = null; script.remove(); reject(error); }
      else resolve(window.AMap);
    }
    window.__falconsAMapReady = () => finish(window.AMap?.Map ? null : new Error("load_failed"));
    script.onerror = () => finish(new Error("load_failed"));
    script.src = "https://webapi.amap.com/maps?" + new URLSearchParams({ v: "2.0", key: config.key,
      callback: "__falconsAMapReady" });
    document.head.append(script);
  });
  return sdkPromise;
}

// Convert the browser location to the cinema map's coordinate system before comparing distances.
export function toMapPosition(AMap, coords) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("conversion")), 7000);
    // Pass GPS coordinates in longitude, latitude order and convert them to the AMap coordinates used by cinema markers.
    AMap.convertFrom([coords.longitude, coords.latitude], "gps", (status, result) => {
      clearTimeout(timer);
      const point = result?.locations?.[0];
      if (status !== "complete" || !point) return reject(new Error("conversion"));
      const position = [point.getLng(), point.getLat()];
      if (position.some((v) => !Number.isFinite(v)) || Math.abs(position[0]) > 180 || Math.abs(position[1]) > 90) return reject(new Error("conversion"));
      resolve(position);
    });
  });
}
// Look up a nearby address from the map coordinates so customers can check their location.
export function addressFor(AMap, position) {
  return new Promise((resolve) => {
    // If reverse geocoding times out, return null. The map and distance calculations can still use the coordinates.
    const timer = setTimeout(() => resolve(null), 5000);
    AMap.plugin("AMap.Geocoder", () => new AMap.Geocoder({ extensions: "base" }).getAddress(position, (status, result) => {
      clearTimeout(timer);
      resolve(status === "complete" ? result?.regeocode?.addressComponent || null : null);
    }));
  });
}
