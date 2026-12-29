const adjectives = [
  "brave", "calm", "clever", "eager", "fizzy", "gentle", "happy", "jolly", "kind", "lively",
  "merry", "nice", "proud", "quick", "rusty", "silly", "tidy", "vivid", "wild", "zesty",
  "bold", "cool", "deep", "epic", "fast", "good", "huge", "iron", "just", "keen",
  "loud", "mild", "neat", "open", "pure", "rare", "safe", "tall", "vast", "warm",
  "cyan", "dark", "gold", "jade", "lime", "navy", "pink", "plum", "ruby", "teal"
];

const animals = [
  "bear", "bird", "bull", "cat", "cow", "crow", "deer", "dog", "dove", "duck",
  "fish", "fox", "frog", "goat", "hare", "hawk", "lion", "lynx", "mole", "moth",
  "mule", "owl", "puma", "rat", "seal", "swan", "toad", "wolf", "worm", "yak",
  "ape", "bat", "bee", "bug", "cod", "cub", "doe", "eel", "elk", "fly",
  "jay", "kit", "koi", "pup", "ram", "ray", "roach", "slug", "wasp", "zebra"
];

export function generate3WordCode(): string {
  const pick = (arr: string[]) => arr[Math.floor(Math.random() * arr.length)];
  return `${pick(adjectives)}-${pick(adjectives)}-${pick(animals)}`;
}
