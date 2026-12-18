/**
 * "One screen" edition (its own site, …/marvel-character-roulette-solo/): the stream captures the
 * host's own screen, so there is no OBS mirror. A secret hero is hidden on this very screen — the
 * host guesses too — and the same buttons show / hide it. `?solo=1` turns it on anywhere (testing).
 */
const param = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('solo') : null;
export const SOLO = import.meta.env.BASE_URL.includes('-solo') || param === '1';
