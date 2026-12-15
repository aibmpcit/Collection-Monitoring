type CategoryModule = typeof import("../src/services/remarkCategories.js");

/** The built-in categories without a database, for tests that check the exact queries a route sends. */
export function builtInCategoryService(actual: CategoryModule) {
  const rows = actual.BUILT_IN_CATEGORIES.map(([value, label], index) => ({
    value, label, active: true, builtIn: true, locked: actual.LOCKED_CATEGORIES.has(value), sortOrder: (index + 1) * 10
  }));
  return {
    ...actual,
    listRemarkCategories: async () => rows,
    isKnownRemarkCategory: async (value: string) => rows.some(row => row.value === value),
    resolveRemarkCategory: async (candidate?: string) => (rows.some(row => row.value === candidate) ? candidate! : actual.DEFAULT_CATEGORY)
  };
}
