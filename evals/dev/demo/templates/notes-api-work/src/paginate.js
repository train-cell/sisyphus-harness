// Returns one page of notes. Pages start at 1 and hold `size` items.
export function paginate(items, page, size) {
  const start = (page - 1) * size;
  return items.slice(start, start + size - 1);
}
