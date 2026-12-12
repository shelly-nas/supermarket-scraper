import AhApiClient from "../clients/AhApiClient";
import AldiApiClient from "../clients/AldiApiClient";
import DaApiClient from "../clients/DaApiClient";
import DirkApiClient from "../clients/DirkApiClient";
import HoogvlietApiClient from "../clients/HoogvlietApiClient";
import JumboApiClient from "../clients/JumboApiClient";
import LidlApiClient from "../clients/LidlApiClient";
import PlusApiClient from "../clients/PlusApiClient";
import ReclamefolderApiClient from "../clients/ReclamefolderApiClient";
import ApiClient from "../clients/ApiClient";
import CatalogClient from "../clients/catalog/CatalogClient";
import AhCatalogClient from "../clients/catalog/AhCatalogClient";
import LidlCatalogClient from "../clients/catalog/LidlCatalogClient";
import HoogvlietCatalogClient from "../clients/catalog/HoogvlietCatalogClient";
import JumboCatalogClient from "../clients/catalog/JumboCatalogClient";
import DirkCatalogClient from "../clients/catalog/DirkCatalogClient";
import PlusCatalogClient from "../clients/catalog/PlusCatalogClient";
import AldiCatalogClient from "../clients/catalog/AldiCatalogClient";
import EtosCatalogClient from "../clients/catalog/EtosCatalogClient";
import DaCatalogClient from "../clients/catalog/DaCatalogClient";
import KruidvatCatalogClient from "../clients/catalog/KruidvatCatalogClient";
import { KRUIDVAT, TREKPLEISTER } from "../clients/kruidvat/KruidvatSite";
import { serverLogger } from "./Logger";
import PostgresDataContext from "../data/PostgresDataContext";
import { getDatabaseConfig } from "../config/database";
import type { CategorizedName } from "../clients/lidl/LidlCheckjebon";

/** AH's catalog names with their category: what the Lidl checkjebon additions learn food from. */
async function ahCatalogNames(): Promise<CategorizedName[]> {
  const result = await PostgresDataContext.getInstance(getDatabaseConfig()).query<CategorizedName>(
    "SELECT name, category FROM products WHERE supermarket = 'Albert Heijn' AND in_catalog = true"
  );
  return result.rows;
}

export function getSupermarketClient(name: string): ApiClient {
  switch (name) {
    case "Albert Heijn":
      return new AhApiClient();
    case "Aldi":
      return new AldiApiClient();
    case "Dirk":
      return new DirkApiClient();
    case "Hoogvliet":
      return new HoogvlietApiClient();
    case "Jumbo":
      return new JumboApiClient();
    case "Lidl":
      return new LidlApiClient();
    case "PLUS":
      return new PlusApiClient();
    // Drugstores: folder offers from reclamefolder.nl, the fallback when the
    // assortment run (which also reads the offers) fails.
    case "Etos":
    case "Kruidvat":
    case "Trekpleister":
      return new ReclamefolderApiClient(name);
    case "DA":
      return new DaApiClient();
    default:
      serverLogger.error(
        "Supermarket client not found for: " + name
      );
      process.exit(1);
  }
}

/** Supermarkets with a full catalog scraper (see getCatalogClient). */
export const CATALOG_SUPERMARKETS = ["Albert Heijn", "Aldi", "Dirk", "Hoogvliet", "Jumbo", "Lidl", "PLUS", "Etos", "DA", "Kruidvat", "Trekpleister"];

export function getCatalogClient(name: string): CatalogClient | null {
  switch (name) {
    case "Albert Heijn":
      return new AhCatalogClient();
    case "Lidl":
      return new LidlCatalogClient(undefined, ahCatalogNames);
    case "Hoogvliet":
      return new HoogvlietCatalogClient();
    case "Jumbo":
      return new JumboCatalogClient();
    case "Dirk":
      return new DirkCatalogClient();
    case "PLUS":
      return new PlusCatalogClient();
    case "Aldi":
      return new AldiCatalogClient();
    case "Etos":
      return new EtosCatalogClient();
    case "DA":
      return new DaCatalogClient();
    case "Kruidvat":
      return new KruidvatCatalogClient(KRUIDVAT);
    case "Trekpleister":
      return new KruidvatCatalogClient(TREKPLEISTER);
    default:
      return null;
  }
}
