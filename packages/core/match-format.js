export function isPerfectMatch(matchPercent) {
  return matchPercent === 100;
}

export function formatMatchPercent(matchPercent, digits) {
  const rounded = matchPercent.toFixed(digits);
  if (isPerfectMatch(matchPercent) || Number(rounded) < 100) {
    return `${rounded}%`;
  }

  return `${Math.min(matchPercent, 99.99).toFixed(2)}%`;
}
