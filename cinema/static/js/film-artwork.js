// Supplied posters, served locally. The database remains the source of film facts.
// 维护站内已有影片和本地海报资源之间的对应关系。
const artwork = Object.freeze({
  'Resident Evil (2026)': 'resident-evil-2026.png',
  'Tenzing': 'tenzing.png',
  'The Love Hypothesis': 'love-hypothesis.png',
  '牛来 (Niu Lai)': 'niu-lai.png',
  'The Shawshank Redemption': 'shawshank-redemption.png',
  "Interstellar": "interstellar.jpg",
  "Inception": "inception.jpg",
  "Zootopia": "zootopia.jpg",
  "Spirited Away": "spirited-away.png",
  "Harry Potter and the Philosopher's Stone": "harry-potter.jpg",
});

// 由影片资料查找已配置的海报，页面层负责处理找不到海报的情况。
export function filmArtwork(film) {
  // 只查询映射表自身的键，避免把对象原型上的同名属性识别为海报文件。
  const filename = Object.hasOwn(artwork, film.title) ? artwork[film.title] : null;
  // 有映射才构造本地资源路径，缺少海报时返回空值，交给页面显示替代样式。
  return filename ? `/static/assets/${filename}` : null;
}
