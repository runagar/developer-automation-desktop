const PR_LINK = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g;

export function findPrLinks(text: string): string[] {
  return text.match(PR_LINK) ?? [];
}
