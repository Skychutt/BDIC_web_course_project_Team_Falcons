import { esc } from './ui.js';
import { tx } from './locale.js';

// 使用平台返回的十分制均分和评分人数。无人评分时显示“暂无评分”，避免误解成零分。
export function filmRating(film) {
  const rating = film.rating;
  // 没有投票或均分为空时单独显示暂无评分，不把缺失值作为 0 分参与展示。
  if (!rating?.count || rating.average == null) return tx('No ratings yet', '暂无评分');
  // 只在展示时按语言格式化人数和均分，原始数值仍可用于比较和排序。
  const votes = Number(rating.count).toLocaleString(tx('en-US', 'zh-CN'));
  return `<span class="film-score"><strong>★ ${esc(Number(rating.average).toFixed(1))}</strong><span> / 10</span></span><span class="rating-votes">${votes} ${tx('ratings', '条评分')}</span>`;
}
