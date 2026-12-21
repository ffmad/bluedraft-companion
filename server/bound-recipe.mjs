// Native builds materialize <stem>.<pid>.<index>.bound.sculta next to
// <stem>.sculta. An interrupted build can leave the compiler copy behind.
// Only disregard that exact artifact when the editable sibling is present.
export function boundRecipeSource(file) {
  const match=/^((?:[\w-]+\/)*[\w-]+)\.[1-9]\d{0,9}\.\d{1,9}\.bound\.sculta$/.exec(file);
  return match ? match[1]+".sculta" : null;
}
