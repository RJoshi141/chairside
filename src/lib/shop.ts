// v1 serves one shop, configured by env. With real phone numbers the shop will
// come from the number that was dialed; callers of this are the places to change.
export function currentShopId(): string {
  const id = process.env.SHOP_ID;
  if (!id) throw new Error("SHOP_ID is not set");
  return id;
}
