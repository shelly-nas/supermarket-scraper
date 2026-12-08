import { AxiosInstance } from "axios";
import ApiClient from "./ApiClient";
import { scraperLogger } from "../utils/Logger";
import { folderExpireDate } from "../utils/Promotion";
import DaSite from "./da/DaSite";
import { crawlDa, mapDaOffer } from "./catalog/DaCatalogClient";

const PAUSE_MS = 300;

/**
 * DA's offers without its assortment (CATALOG_ENABLED=false, or when the
 * assortment step failed). da.nl renders only the first 24 offers of its offers page on the
 * server, so this reads every product page like the catalog does.
 */
class DaApiClient extends ApiClient {
  public name = "DA";

  private site: DaSite;

  constructor(http?: AxiosInstance, private pauseMs: number = PAUSE_MS) {
    super();
    this.site = new DaSite(http);
    scraperLogger.debug(`Created a '${this.name}' API Client instance.`);
  }

  public async fetchDiscounts(): Promise<{
    discounts: IProductDiscountDetails[];
    expireDate: string;
  }> {
    const now = new Date();
    const discounts: IProductDiscountDetails[] = [];
    await crawlDa(this.site, this.pauseMs, async (products) => {
      for (const product of products) {
        const offer = mapDaOffer(product, now);
        if (offer) discounts.push(offer);
      }
    });
    scraperLogger.info(`Total DA discounts: ${discounts.length}`);
    return { discounts, expireDate: folderExpireDate(discounts) };
  }
}

export default DaApiClient;
