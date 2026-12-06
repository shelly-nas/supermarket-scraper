import axios, { AxiosInstance } from "axios";
import { scraperLogger } from "../../utils/Logger";

// Reclamefolder.nl (DPG Media) publishes the folder offers of Dutch shops and
// allows crawling (robots.txt "Allow: /"). Its site reads them from this
// public GraphQL API: offersSearch with a filter on the shop name, paged by
// offset ("after" is the number of offers already read).
export const RECLAMEFOLDER_GRAPHQL = "https://graphql.reclamefolder.nl/";
const PAGE_SIZE = 100;
const MAX_PAGES = 50;
const REQUEST_DELAY_MS = 300;
const MAX_ATTEMPTS = 4;
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36";

const OFFERS_QUERY = `query offers($optionFilters: [OfferOptionFilter!], $first: Int, $after: ID) {
  offersSearch(optionFilters: $optionFilters, first: $first, after: $after) {
    totalCount
    pageInfo { hasNextPage }
    edges { node {
      id heading description normalPrice offerPrice validFrom validThru deeplinkUrl brands
      image { imageUrl }
      googleProductCategories { name }
    } }
  }
}`;

export interface ReclamefolderOffer {
  id: string;
  heading: string;
  description: string | null;
  normalPrice: number | null;
  offerPrice: number | null;
  validFrom: string | null;
  validThru: string | null;
  deeplinkUrl: string | null;
  brands: string[] | null;
  image: { imageUrl: string | null } | null;
  googleProductCategories: { name: string }[] | null;
}

interface OffersPage {
  offersSearch: {
    totalCount: number;
    pageInfo: { hasNextPage: boolean };
    edges: { node: ReclamefolderOffer }[];
  };
}

class GraphqlError extends Error {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class ReclamefolderGraphql {
  private http: AxiosInstance;

  constructor(http?: AxiosInstance) {
    this.http =
      http ??
      axios.create({
        baseURL: RECLAMEFOLDER_GRAPHQL,
        timeout: 60000,
        headers: { "User-Agent": USER_AGENT, "Content-Type": "application/json" },
      });
  }

  /** One GraphQL call; HTTP 429/5xx and network errors are retried, GraphQL errors are not. */
  private async query<T>(step: string, variables: Record<string, unknown>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await this.http.post("", { query: OFFERS_QUERY, variables });
        if (response.data?.errors?.length) {
          throw new GraphqlError(`Reclamefolder ${step}: ${response.data.errors[0].message}`);
        }
        return response.data.data as T;
      } catch (error: any) {
        if (error instanceof GraphqlError) throw error;
        const status = error?.response?.status;
        const retryable = !status || status === 429 || status >= 500;
        if (!retryable || attempt >= MAX_ATTEMPTS) {
          throw new Error(`Reclamefolder ${step}: ${status ? `HTTP ${status}` : error?.message ?? "request failed"}`);
        }
        scraperLogger.warn(`Reclamefolder: ${step} ${status ?? error?.message}, retry ${attempt}/${MAX_ATTEMPTS - 1}`);
        await sleep(REQUEST_DELAY_MS * 2 ** attempt * 5);
      }
    }
  }

  /** All current offers of one shop, by its name on reclamefolder.nl ("Kruidvat"). */
  async offers(retailerName: string): Promise<ReclamefolderOffer[]> {
    const offers: ReclamefolderOffer[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const data = await this.query<OffersPage>(`offers ${retailerName} page ${page + 1}`, {
        optionFilters: [{ entity: "Offer", property: "retailerName", value: retailerName }],
        first: PAGE_SIZE,
        after: String(page * PAGE_SIZE),
      });
      const result = data.offersSearch;
      offers.push(...result.edges.map((edge) => edge.node));
      if (!result.pageInfo.hasNextPage || result.edges.length === 0) {
        scraperLogger.debug(`Reclamefolder: ${offers.length}/${result.totalCount} offers of ${retailerName}`);
        return offers;
      }
      await sleep(REQUEST_DELAY_MS);
    }
    throw new Error(`Reclamefolder offers ${retailerName}: more than ${MAX_PAGES} pages`);
  }
}

export default ReclamefolderGraphql;
