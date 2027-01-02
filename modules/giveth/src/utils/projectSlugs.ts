import { type Data, ErrorException, unwrap } from "@evmcrispr/sdk";
export function projectSlugs(values: Data[]) {
  const slugs = values.map(unwrap);
  if (slugs.length === 0) {
    throw new ErrorException("<projects> must not be empty");
  }
  for (const slug of slugs) {
    if (typeof slug !== "string" || !slug) {
      throw new ErrorException(
        `<projects> must contain project slugs, got ${slug}`,
      );
    }
  }
  if (new Set(slugs).size !== slugs.length) {
    throw new ErrorException("<projects> contains duplicate slugs");
  }
  return slugs.map(String);
}
