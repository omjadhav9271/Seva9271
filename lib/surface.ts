/* What part of Seva is switched on for customers and runners.
 *
 * While Saathi (errands) is the only live service, the marketplace screens built for the other
 * categories (provider directory, escrow bookings, wallet) are hidden, not deleted. Their code,
 * routes and data stay as they are; admins can still open them. Set
 * NEXT_PUBLIC_SEVA_SURFACE=full to bring the full marketplace back.
 */
export const SAATHI_ONLY = process.env.NEXT_PUBLIC_SEVA_SURFACE !== 'full';

/** Where the hidden marketplace pages send a non-admin while SAATHI_ONLY is on. */
export const SAATHI_HOME = '/services/saathi';

/* Routes that belong to the hidden marketplace. /bookings/* and /wallet stay reachable by URL
   so nobody loses sight of an old booking or a balance; they are only removed from the menus. */
const HIDDEN_PREFIXES = ['/providers'];
const HIDDEN_EXACT = ['/services'];

export function isHiddenRoute(pathname: string): boolean {
  if (!SAATHI_ONLY) return false;
  return HIDDEN_EXACT.includes(pathname)
    || HIDDEN_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/'));
}
