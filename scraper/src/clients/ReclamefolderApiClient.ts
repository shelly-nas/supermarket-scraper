import { AxiosInstance } from "axios";
import moment from "moment";
import ApiClient from "./ApiClient";
import { scraperLogger } from "../utils/Logger";
import { parseQuantity } from "../utils/Quantity";
import ReclamefolderGraphql, { ReclamefolderOffer } from "./reclamefolder/ReclamefolderGraphql";

// Names no Baskit category, so the name classifier decides: drugstore
// folders also carry food, toys and household goods.
const DEFAULT_CATEGORY = "Folderaanbieding";

// Promotion wording in a heading or description: "2+2 gratis", "1+1 gratis",
// "2e halve prijs", "40% korting", "3 voor 10,00".
const PROMOTION_LABEL =
  /(\d+\s*\+\s*\d+\s*gratis|\d+e\s*(?:voor\s*)?halve\s*prijs|\d+(?:[.,]\d+)?\s*%\s*korting|\d+\s*voor\s*€?\s*\d+(?:[.,]\d{1,2})?)/i;

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Decodes the HTML entities reclamefolder leaves in its texts ("Body &amp; Mind"). */
export function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/** The promotion as the shop words it, else the discount as a percentage. */
export function promotionLabel(offer: ReclamefolderOffer, regular: number, price: number): string {
  const label = `${offer.heading} ${offer.description ?? ""}`.match(PROMOTION_LABEL);
  if (label) return label[1].replace(/\s+/g, " ").toLowerCase();
  return `${Math.round((1 - price / regular) * 100)}% korting`;
}

/**
 * The brand from reclamefolder's brand list that the name starts with as
 * whole words, the longest one ("L'Oréal Elvive" over "L'Oréal"). The list
 * also names brands the name does not ("Sun" for "Jil Sander Sun"), which
 * are not trusted.
 */
export function offerBrand(offer: ReclamefolderOffer, name: string): string | null {
  const lower = name.toLowerCase();
  const brands = (offer.brands ?? [])
    .map(decodeEntities)
    .filter((brand) => {
      const b = brand.toLowerCase();
      return b && lower.startsWith(b) && (lower.length === b.length || /\s/.test(lower[b.length]));
    })
    .sort((a, b) => b.length - a.length);
  return brands[0] ?? null;
}

/** The most specific product category reclamefolder gives ("parfum"), capitalized, else "Folderaanbieding". */
export function offerCategory(offer: ReclamefolderOffer): string {
  const categories = offer.googleProductCategories ?? [];
  const name = categories[categories.length - 1]?.name?.trim();
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : DEFAULT_CATEGORY;
}

/**
 * The pack quantity from the name, else from a short description or a price
 * example ("Prijsvoorbeeld: shampoo 2 x 250 ml"); longer descriptions mention
 * other sizes ("60% less plastic than 2x 250ml bottles").
 */
function offerQuantity(name: string, description: string) {
  const fromName = parseQuantity(name);
  if (fromName) return fromName;
  if (description.length <= 40 || /^prijsvoorbeeld/i.test(description)) return parseQuantity(description);
  return null;
}

/**
 * Maps a folder offer to a discount; null when it is not a price promotion
 * (no offer price below the folder price, as for gift sets shown at their
 * normal price) or not valid at `now`. Prices are for the pack the folder
 * shows, e.g. 4 x 150 ml for "2+2 gratis".
 */
export function mapReclamefolderOffer(
  offer: ReclamefolderOffer,
  shop: string,
  now: Date = new Date()
): IProductDiscountDetails | null {
  const regular = offer.normalPrice;
  const price = offer.offerPrice;
  if (typeof regular !== "number" || typeof price !== "number") return null;
  if (price <= 0 || price >= regular - 0.001) return null;

  const validThru = moment(offer.validThru);
  if (!offer.validThru || !validThru.isValid() || validThru.toDate() <= now) return null;
  if (offer.validFrom && moment(offer.validFrom).toDate() > now) return null;

  const name = decodeEntities(offer.heading);
  if (!name) return null;
  const description = decodeEntities(offer.description ?? "").replace(/^-$/, "");

  return {
    name,
    originalPrice: round2(regular),
    discountPrice: round2(price),
    unitPrice: null,
    quantity: offerQuantity(name, description),
    specialDiscount: promotionLabel(offer, regular, price),
    category: offerCategory(offer),
    supermarket: shop,
    expireDate: validThru.toISOString(true),
    productUrl: offer.deeplinkUrl,
    imageUrl: offer.image?.imageUrl ?? null,
    brand: offerBrand(offer, name),
  };
}

/**
 * The discounts among a shop's folder offers. Offers are matched by name, so
 * of offers with the same name (variants with their own price example) the
 * cheapest is kept.
 */
export function reclamefolderDiscounts(
  offers: ReclamefolderOffer[],
  shop: string,
  now: Date = new Date()
): IProductDiscountDetails[] {
  const byName = new Map<string, IProductDiscountDetails>();
  for (const offer of offers) {
    const discount = mapReclamefolderOffer(offer, shop, now);
    if (!discount) continue;
    const key = discount.name.toLowerCase();
    const known = byName.get(key);
    if (!known || discount.discountPrice < known.discountPrice) byName.set(key, discount);
  }
  return [...byName.values()];
}

/**
 * The run's expiry: the earliest end date. Drugstores mix weekly and two-week
 * folders; the next run must follow the first one that ends, or a new weekly
 * folder would be missed until the longer one ends.
 */
export function earliestExpireDate(discounts: IProductDiscountDetails[]): string {
  const dates = discounts.map((d) => d.expireDate).sort((a, b) => moment(a).valueOf() - moment(b).valueOf());
  return dates[0] ?? moment().endOf("isoWeek").toISOString(true);
}

/**
 * Weekly offers of a shop without its own usable API (the drugstores), read
 * from reclamefolder.nl. `retailerName` is the shop's name there.
 */
class ReclamefolderApiClient extends ApiClient {
  public name: string;

  private api: ReclamefolderGraphql;

  constructor(name: string, private retailerName: string = name, http?: AxiosInstance) {
    super();
    this.name = name;
    this.api = new ReclamefolderGraphql(http);
    scraperLogger.debug(`Created a '${this.name}' API Client instance.`);
  }

  public async fetchDiscounts(): Promise<{
    discounts: IProductDiscountDetails[];
    expireDate: string;
  }> {
    scraperLogger.debug(`Fetching ${this.name} discounts via reclamefolder.nl`);
    const offers = await this.api.offers(this.retailerName);
    const discounts = reclamefolderDiscounts(offers, this.name);
    const expireDate = earliestExpireDate(discounts);
    scraperLogger.info(
      `Total ${this.name} discounts: ${discounts.length} of ${offers.length} folder offers, first end: ${expireDate}`
    );
    return { discounts, expireDate };
  }
}

export default ReclamefolderApiClient;
