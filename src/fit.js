/**
 * Where `object-fit` and `object-position` put a picture in its box.
 *
 * @typedef {{ x: number, y: number, width: number, height: number }} Rect
 *
 * @param {{ width: number, height: number }} picture its natural size
 * @param {{ width: number, height: number }} box the element's content box
 * @param {string} how computed `object-fit`
 * @param {string} where computed `object-position`
 * @returns {{ whole: Rect, seen: Rect } | null} the whole picture and the part
 *   of it that shows, in the box's pixels, or null if none of it does
 */
export function fit(picture, box, how, where) {
  if (!(picture.width > 0 && picture.height > 0 && box.width > 0 && box.height > 0)) return null;
  let kx = box.width / picture.width;
  let ky = box.height / picture.height;
  if (how === 'cover') kx = ky = Math.max(kx, ky);
  else if (how === 'contain') kx = ky = Math.min(kx, ky);
  else if (how === 'none') kx = ky = 1;
  else if (how === 'scale-down') kx = ky = Math.min(1, kx, ky);

  const width = picture.width * kx;
  const height = picture.height * ky;
  const [px = '50%', py = '50%'] = where.match(/calc\([^)]*\)|\S+/g) ?? [];
  const whole = { x: along(px, box.width - width), y: along(py, box.height - height), width, height };

  const x = Math.max(0, whole.x);
  const y = Math.max(0, whole.y);
  const seen = { x, y, width: Math.min(box.width, whole.x + width) - x, height: Math.min(box.height, whole.y + height) - y };
  return seen.width > 0 && seen.height > 0 ? { whole, seen } : null;
}

/** `20px`, `50%` or `calc(100% - 20px)`, given the room that is left over. @param {string} value @param {number} room */
function along(value, room) {
  let sum = 0;
  for (const [, sign, n, unit] of value.matchAll(/([+-]?)\s*([\d.]+)(%|px)/g)) {
    sum += (sign === '-' ? -1 : 1) * Number(n) * (unit === '%' ? room / 100 : 1);
  }
  return sum;
}
