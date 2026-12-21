import type { Prisma } from "@prisma/client";

/**
 * A dish customers may see and order: not archived and with at least one photo.
 * A dish without a photo stays a draft, however it was added (one by one, imported or from a
 * reel), until the restaurant adds one.
 */
export const LIVE_DISH = { archived: false, images: { some: {} } } satisfies Prisma.MenuItemWhereInput;
