let sdkPromise;
// 按需加载高德地图脚本，统一处理加载成功、失败和超时。
export function loadAMap(config) {
  if (!config.enabled) return Promise.reject(new Error("not_configured"));
  // 先复用已加载的 SDK，如果仍在加载就让多个调用者等待同一个 Promise，避免重复插入脚本。
  if (window.AMap?.Map) return Promise.resolve(window.AMap);
  if (sdkPromise) return sdkPromise;
  // 将地图服务请求指向本站代理，服务端负责附加安全码。
  window._AMapSecurityConfig = { serviceHost: location.origin + config.service_host };
  sdkPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    const timer = setTimeout(() => finish(new Error("load_failed")), 15000);
    let done = false;
    function finish(error) {
      // 超时、脚本错误和加载成功可能先后触发，done 确保只处理最先到达的结果。
      if (done) return;
      done = true;
      clearTimeout(timer);
      // 失败后清除缓存的 Promise 和脚本，下一次点击可以重新加载。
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

// 将浏览器定位坐标转换到影院地图所用坐标系后才能比较距离。
export function toMapPosition(AMap, coords) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("conversion")), 7000);
    // 浏览器提供的 GPS 坐标先按经度、纬度排列，再转换到影院标记使用的高德坐标系。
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
// 根据地图坐标反查附近地址，供顾客核对定位结果。
export function addressFor(AMap, position) {
  return new Promise((resolve) => {
    // 逆地理编码超时只返回空地址，仍可用已取得的坐标显示位置和计算距离。
    const timer = setTimeout(() => resolve(null), 5000);
    AMap.plugin("AMap.Geocoder", () => new AMap.Geocoder({ extensions: "base" }).getAddress(position, (status, result) => {
      clearTimeout(timer);
      resolve(status === "complete" ? result?.regeocode?.addressComponent || null : null);
    }));
  });
}
