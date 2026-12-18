import translations from "../assets/cinema-translations.json" with { type: "json" };
import { getLanguage, tx } from "./locale.js";

const districts = {
  Dongcheng: "东城区", Xicheng: "西城区", Chaoyang: "朝阳区", Fengtai: "丰台区",
  Shijingshan: "石景山区", Haidian: "海淀区", Mentougou: "门头沟区", Fangshan: "房山区",
  Tongzhou: "通州区", Shunyi: "顺义区", Changping: "昌平区", Daxing: "大兴区",
  Huairou: "怀柔区", Pinggu: "平谷区", Miyun: "密云区", Yanqing: "延庆区",
};
const districtCodes = {
  110101: "Dongcheng", 110102: "Xicheng", 110105: "Chaoyang", 110106: "Fengtai",
  110107: "Shijingshan", 110108: "Haidian", 110109: "Mentougou", 110111: "Fangshan",
  110112: "Tongzhou", 110113: "Shunyi", 110114: "Changping", 110115: "Daxing",
  110116: "Huairou", 110117: "Pinggu", 110118: "Miyun", 110119: "Yanqing",
};
const brands = {
  "万达影城": "Wanda Cinema", "保利国际影城": "Poly International Cinema", "横店影城": "Hengdian Cinema",
  "中华电影院": "Zhonghua Cinema", "北京站电影院": "Beijing Railway Station Cinema",
  "首都电影院": "Capital Cinema", "英皇电影城": "Emperor Cinemas", "地质礼堂": "Geological Hall",
};
// 根据地区资料定位译名，筛选条件仍使用服务器提供的地区标识。
export function districtLabel(district) {
  const name = district?.name;
  // 用行政编码找到标准名称，只有当前名称仍是已知中英文之一才翻译，保留自定义名称。
  const canonical = districtCodes[district?.admin_code] ?? name;
  if (!Object.hasOwn(districts, canonical) || (name !== canonical && name !== districts[canonical])) return name;
  return tx(canonical, districts[canonical]);
}
export function venueBrand(name) {
  return tx(Object.hasOwn(brands, name) ? brands[name] : name, name);
}
// 影院名称按已有译文显示，遇到新门店时保留数据库原名。
export function venueName(name) {
  // 影院词典用原名做键，缺少译名时直接显示传入名称。
  return translations.cinemas[name]?.names?.[getLanguage()] ?? name;
}
// 先比对当前地址和译文对应的原地址，门店搬迁后不会误用旧译文。
export function venueAddress(name, address) {
  const entry = translations.cinemas[name];
  // 数据库地址经过修改时旧译文已不对应，必须显示新地址原文。
  return entry && address === entry.source_address ? entry.addresses[getLanguage()] : address;
}
// 只转换符合已知命名规则的影厅编号，自定义厅名按原样显示。
export function auditoriumName(name) {
  // 只转换规定格式的演示厅名，第二个捕获组保留数字编号，自定义影厅名原样显示。
  const match = /^(Screen|Demo Screen|Catalogue Demo) (\d+)$/.exec(name);
  if (!match) return name;
  const prefix = { Screen: "", "Demo Screen": "演示", "Catalogue Demo": "片库演示" }[match[1]];
  return tx(name, `${prefix}${match[2]} 号厅`);
}
