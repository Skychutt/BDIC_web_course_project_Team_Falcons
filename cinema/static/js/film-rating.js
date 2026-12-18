import { esc } from './ui.js';
import { tx } from './locale.js';

// Use the platform's average out of ten and its vote count. Show "No ratings yet" to distinguish an unrated film from a zero score.
export function filmRating(film) {
  const rating = film.rating;
  // Show "No ratings yet" if there are no votes or the average is missing.
  if (!rating?.count || rating.average == null) return tx('No ratings yet', '暂无评分');
  // Apply locale formatting at display time so the original count and average remain available for comparison and sorting.
  const votes = Number(rating.count).toLocaleString(tx('en-US', 'zh-CN'));
  return `<span class="film-score"><strong>★ ${esc(Number(rating.average).toFixed(1))}</strong><span> / 10</span></span><span class="rating-votes">${votes} ${tx('ratings', '条评分')}</span>`;
}
