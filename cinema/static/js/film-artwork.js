// Supplied posters, served locally. The database remains the source of film facts.
// Map films in the catalogue to local poster files.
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

// Look up the poster for this film and let the page handle missing artwork.
export function filmArtwork(film) {
  // Check only the map's own keys so inherited properties cannot be mistaken for poster filenames.
  const filename = Object.hasOwn(artwork, film.title) ? artwork[film.title] : null;
  // Build the local path for known posters or return null so the page can show a fallback.
  return filename ? `/static/assets/${filename}` : null;
}
