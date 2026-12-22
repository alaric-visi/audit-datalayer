/**
 * Checks Schema.org items against Google Search's structured data requirements.
 *
 * Rules reflect Google Search Central documentation as of October 2026, including retirements:
 * How-to (2023), sitelinks search box (Nov 2024), course info / claim review / estimated salary /
 * special announcement / vehicle listing (2025), practice problems (Jan 2026) and FAQ (May 2026).
 * Google changes these; the specs below are plain data so they're easy to update.
 */
import type { EligibilityStatus, FeatureCheck, Finding, Issue, SchemaItem, SchemaValidation } from './types';
import { isPlainObject, resolveUrl, truncate } from './html-utils';

type Obj = Record<string, unknown>;
const DOCS = 'https://developers.google.com/search/docs/appearance/structured-data/';
const SCHEMA_PREFIX = /^https?:\/\/(www\.)?schema\.org\//i;

/* ------------------------------------------------------------------ */
/* @id references                                                      */
/* ------------------------------------------------------------------ */

/** A node that only points at another node: { "@id": "#org" } (optionally with @type). */
export function isRef(value: unknown): boolean {
    return isPlainObject(value) && typeof value['@id'] === 'string' && Object.keys(value).every((k) => k === '@id' || k === '@type');
}

const refId = (value: unknown) => (value as Obj)['@id'] as string;

/** Index of every node with an @id across the page, so references can be followed (Yoast-style graphs). */
export class GraphIndex {
    private byId = new Map<string, Obj>();

    /** Relative ids ("#org") are resolved against `baseUrl`, so they match their absolute form. */
    constructor(
        items: SchemaItem[],
        private readonly baseUrl = '',
    ) {
        for (const item of items) this.collect(item.data, 0);
    }

    private key(id: string): string {
        return id.startsWith('_:') ? id : resolveUrl(id, this.baseUrl);
    }

    private collect(value: unknown, depth: number): void {
        if (depth > 25) return;
        if (Array.isArray(value)) {
            value.forEach((v) => this.collect(v, depth + 1));
        } else if (isPlainObject(value)) {
            const id = value['@id'];
            if (typeof id === 'string' && !isRef(value)) {
                const existing = this.byId.get(this.key(id));
                if (!existing || Object.keys(value).length > Object.keys(existing).length) this.byId.set(this.key(id), value);
            }
            for (const v of Object.values(value)) this.collect(v, depth + 1);
        }
    }

    has(id: string): boolean {
        return this.byId.has(this.key(id));
    }

    resolve(value: unknown): unknown {
        return isRef(value) ? (this.byId.get(this.key(refId(value))) ?? value) : value;
    }
}

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);

function isPresent(v: unknown): boolean {
    if (v === undefined || v === null) return false;
    if (typeof v === 'string') return v.trim() !== '';
    if (Array.isArray(v)) return v.some(isPresent);
    if (isPlainObject(v)) return Object.keys(v).length > 0;
    return true;
}

/** All present values at a dotted path, following arrays and @id references. */
export function valuesAt(node: unknown, path: string, index: GraphIndex): unknown[] {
    let current: unknown[] = [node];
    for (const key of path.split('.')) {
        const next: unknown[] = [];
        for (const raw of current) {
            for (const v of asList(index.resolve(raw))) {
                const resolved = index.resolve(v);
                if (isPlainObject(resolved) && key in resolved) {
                    for (const child of asList(resolved[key])) next.push(index.resolve(child));
                }
            }
        }
        current = next;
    }
    return current.filter(isPresent);
}

export function typesOf(value: unknown): string[] {
    if (!isPlainObject(value)) return [];
    return asList(value['@type'])
        .filter((t): t is string => typeof t === 'string')
        .map((t) => t.replace(SCHEMA_PREFIX, '').replace(/^schema:/i, ''));
}

/* ------------------------------------------------------------------ */
/* Type groups                                                         */
/* ------------------------------------------------------------------ */

const set = (...names: string[]) => new Set(names);

const PRODUCT = set('Product', 'ProductGroup', 'IndividualProduct', 'ProductModel', 'SomeProducts');
const ARTICLE = set(
    'Article',
    'NewsArticle',
    'BlogPosting',
    'LiveBlogPosting',
    'AnalysisNewsArticle',
    'OpinionNewsArticle',
    'ReportageNewsArticle',
    'ReviewNewsArticle',
    'BackgroundNewsArticle',
    'AskPublicNewsArticle',
    'SatiricalArticle',
    'ScholarlyArticle',
    'TechArticle',
    'Report',
);
const EVENT = set(
    'Event',
    'BusinessEvent',
    'ChildrensEvent',
    'ComedyEvent',
    'CourseInstance',
    'DanceEvent',
    'DeliveryEvent',
    'EducationEvent',
    'EventSeries',
    'ExhibitionEvent',
    'Festival',
    'FoodEvent',
    'Hackathon',
    'LiteraryEvent',
    'MusicEvent',
    'PublicationEvent',
    'SaleEvent',
    'ScreeningEvent',
    'SocialEvent',
    'SportsEvent',
    'TheaterEvent',
    'VisualArtsEvent',
);
const LOCAL_BUSINESS = set(
    'LocalBusiness',
    'AnimalShelter',
    'ArchiveOrganization',
    'AutomotiveBusiness',
    'AutoBodyShop',
    'AutoDealer',
    'AutoPartsStore',
    'AutoRental',
    'AutoRepair',
    'AutoWash',
    'GasStation',
    'MotorcycleDealer',
    'MotorcycleRepair',
    'ChildCare',
    'Dentist',
    'DryCleaningOrLaundry',
    'EmergencyService',
    'FireStation',
    'Hospital',
    'PoliceStation',
    'EmploymentAgency',
    'EntertainmentBusiness',
    'AmusementPark',
    'ArtGallery',
    'Casino',
    'ComedyClub',
    'MovieTheater',
    'NightClub',
    'FinancialService',
    'AccountingService',
    'AutomatedTeller',
    'BankOrCreditUnion',
    'InsuranceAgency',
    'FoodEstablishment',
    'Bakery',
    'BarOrPub',
    'Brewery',
    'CafeOrCoffeeShop',
    'Distillery',
    'FastFoodRestaurant',
    'IceCreamShop',
    'Restaurant',
    'Winery',
    'GovernmentOffice',
    'PostOffice',
    'HealthAndBeautyBusiness',
    'BeautySalon',
    'DaySpa',
    'HairSalon',
    'HealthClub',
    'NailSalon',
    'TattooParlor',
    'HomeAndConstructionBusiness',
    'Electrician',
    'GeneralContractor',
    'HVACBusiness',
    'HousePainter',
    'Locksmith',
    'MovingCompany',
    'Plumber',
    'RoofingContractor',
    'InternetCafe',
    'LegalService',
    'Attorney',
    'Notary',
    'Library',
    'LodgingBusiness',
    'BedAndBreakfast',
    'Campground',
    'Hostel',
    'Hotel',
    'Motel',
    'Resort',
    'MedicalBusiness',
    'MedicalClinic',
    'Optician',
    'Pharmacy',
    'Physician',
    'ProfessionalService',
    'RadioStation',
    'RealEstateAgent',
    'RecyclingCenter',
    'SelfStorage',
    'ShoppingCenter',
    'SportsActivityLocation',
    'BowlingAlley',
    'ExerciseGym',
    'GolfCourse',
    'PublicSwimmingPool',
    'SkiResort',
    'SportsClub',
    'StadiumOrArena',
    'TennisComplex',
    'Store',
    'BikeStore',
    'BookStore',
    'ClothingStore',
    'ComputerStore',
    'ConvenienceStore',
    'DepartmentStore',
    'ElectronicsStore',
    'Florist',
    'FurnitureStore',
    'GardenStore',
    'GroceryStore',
    'HardwareStore',
    'HobbyShop',
    'HomeGoodsStore',
    'JewelryStore',
    'LiquorStore',
    'MensClothingStore',
    'MobilePhoneStore',
    'MovieRentalStore',
    'MusicStore',
    'OfficeEquipmentStore',
    'OutletStore',
    'PawnShop',
    'PetStore',
    'ShoeStore',
    'SportingGoodsStore',
    'TireShop',
    'ToyStore',
    'WholesaleStore',
    'TelevisionStation',
    'TouristInformationCenter',
    'TravelAgency',
);
const ORGANIZATION = set(
    'Organization',
    'Corporation',
    'NGO',
    'OnlineBusiness',
    'OnlineStore',
    'EducationalOrganization',
    'CollegeOrUniversity',
    'School',
    'GovernmentOrganization',
    'MedicalOrganization',
    'NewsMediaOrganization',
    'PerformingGroup',
    'SportsOrganization',
    'SportsTeam',
    'Airline',
    'Consortium',
    'ResearchOrganization',
    'WorkersUnion',
    'LibrarySystem',
    'FundingScheme',
);
const SOFTWARE = set('SoftwareApplication', 'MobileApplication', 'WebApplication', 'VideoGame');
const VEHICLE = set('Vehicle', 'Car', 'Motorcycle', 'MotorizedBicycle', 'BusOrCoach');
/** Types Google supports as itemReviewed for review snippets. */
const REVIEWABLE = new Set([
    ...PRODUCT,
    ...LOCAL_BUSINESS,
    ...ORGANIZATION,
    ...EVENT,
    ...SOFTWARE,
    'Book',
    'Course',
    'CreativeWorkSeason',
    'CreativeWorkSeries',
    'Episode',
    'Game',
    'HowTo',
    'MediaObject',
    'Movie',
    'MusicPlaylist',
    'MusicRecording',
    'Recipe',
]);

const isLocalBusiness = (types: string[]) => types.some((t) => LOCAL_BUSINESS.has(t) || (!ORGANIZATION.has(t) && /(Store|Restaurant|Shop)$/.test(t)));

/* ------------------------------------------------------------------ */
/* Feature specs                                                       */
/* ------------------------------------------------------------------ */

/** A dotted path, or alternatives where one must be present (with a readable label). */
type Requirement = string | { label: string; any: string[] };
const anyOf = (label: string, ...paths: string[]): Requirement => ({ label, any: paths });

interface Ctx {
    index: GraphIndex;
    get: (node: unknown, path: string) => unknown[];
    today: string;
}

interface FeatureSpec {
    feature: string;
    docs?: string;
    matches: (types: string[], node: Obj) => boolean;
    /** Skip the feature (no card entry) unless this returns true. */
    appliesIf?: (node: Obj, ctx: Ctx) => boolean;
    status?: 'retired' | 'limited';
    note?: string;
    required?: Requirement[];
    recommended?: Requirement[];
    extra?: (node: Obj, ctx: Ctx) => Finding[];
}

const has = (group: Set<string>) => (types: string[]) => types.some((t) => group.has(t));

function offersOf(node: Obj, ctx: Ctx): Obj[] {
    return [...ctx.get(node, 'offers'), ...ctx.get(node, 'hasVariant.offers')].filter(isPlainObject);
}

const FEATURES: FeatureSpec[] = [
    /* ---- retired or limited ---- */
    {
        feature: 'FAQ',
        matches: (t) => t.includes('FAQPage'),
        status: 'retired',
        note: 'FAQ rich results stopped appearing in Google Search on 7 May 2026. The markup does no harm but no longer earns a rich result.',
    },
    { feature: 'How-to', matches: (t) => t.includes('HowTo'), status: 'retired', note: 'How-to rich results were retired in 2023.' },
    {
        feature: 'Special announcement',
        matches: (t) => t.includes('SpecialAnnouncement'),
        status: 'retired',
        note: 'Retired from Google Search in 2025.',
    },
    { feature: 'Fact check', matches: (t) => t.includes('ClaimReview'), status: 'retired', note: 'Phased out of Google Search results in 2025.' },
    {
        feature: 'Course info',
        matches: (t) => t.includes('Course'),
        status: 'retired',
        note: 'Course info rich results were retired in 2025. The separate Course list carousel needs an ItemList on a summary page.',
    },
    {
        feature: 'Estimated salary',
        matches: (t) => t.includes('Occupation') || t.includes('OccupationAggregationByEmployer'),
        status: 'retired',
        note: 'Retired from Google Search in 2025.',
    },
    { feature: 'Practice problems', matches: (t) => t.includes('Quiz'), status: 'retired', note: 'Retired from Google Search in January 2026.' },
    {
        feature: 'Vehicle listing',
        matches: (t) => t.some((x) => VEHICLE.has(x)) && !t.some((x) => PRODUCT.has(x)),
        status: 'retired',
        note: 'Vehicle listing rich results were retired in 2025. To keep review stars, add Product to @type, e.g. ["Product", "Car"].',
    },
    {
        feature: 'Dataset Search',
        docs: `${DOCS}dataset`,
        matches: (t) => t.includes('Dataset'),
        status: 'limited',
        note: 'Dataset markup is only used by Google Dataset Search, not Google Search.',
        required: ['name', 'description'],
    },

    /* ---- shopping ---- */
    {
        feature: 'Product snippet',
        docs: `${DOCS}product-snippet`,
        matches: has(PRODUCT),
        required: ['name', anyOf('one of review, aggregateRating or offers', 'review', 'aggregateRating', 'offers', 'hasVariant.offers')],
        extra: (node, ctx) => {
            const findings: Finding[] = [];
            const offers = offersOf(node, ctx);
            offers.forEach((offer, i) => {
                const where = offers.length > 1 ? `offers[${i}]` : 'offers';
                if (typesOf(offer).includes('AggregateOffer')) {
                    if (!ctx.get(offer, 'lowPrice').length)
                        findings.push({ ruleId: 'schema/offer-price', severity: 'error', message: 'AggregateOffer needs lowPrice.', path: where });
                    if (!ctx.get(offer, 'priceCurrency').length)
                        findings.push({ ruleId: 'schema/offer-currency', severity: 'error', message: 'AggregateOffer needs priceCurrency.', path: where });
                } else {
                    if (!ctx.get(offer, 'price').length && !ctx.get(offer, 'priceSpecification.price').length) {
                        findings.push({
                            ruleId: 'schema/offer-price',
                            severity: 'error',
                            message: 'Offer needs a price (or priceSpecification.price).',
                            path: where,
                        });
                    }
                    const missing = ['priceCurrency', 'availability'].filter(
                        (p) => !ctx.get(offer, p).length && !ctx.get(offer, `priceSpecification.${p}`).length,
                    );
                    if (missing.length)
                        findings.push({
                            ruleId: 'schema/offer-recommended',
                            severity: 'warning',
                            message: `Offer is missing recommended ${missing.join(' and ')}.`,
                            path: where,
                        });
                }
            });
            if (offers.length && !ctx.get(node, 'review').length && !ctx.get(node, 'aggregateRating').length) {
                findings.push({
                    ruleId: 'schema/offers-without-reviews',
                    severity: 'info',
                    message: "Has offers but no review or aggregateRating. That's valid, but the Rich Results Test may warn about it.",
                });
            }
            if (offers.length && offers.every((o) => typesOf(o).includes('AggregateOffer'))) {
                findings.push({
                    ruleId: 'schema/aggregate-offer',
                    severity: 'info',
                    message: 'Uses AggregateOffer, which qualifies for product snippets but not merchant listings.',
                });
            }
            return findings;
        },
    },
    {
        feature: 'Merchant listing',
        docs: `${DOCS}merchant-listing`,
        matches: has(PRODUCT),
        // Only for pages that sell the product, i.e. with a (non-aggregate) Offer.
        appliesIf: (node, ctx) => offersOf(node, ctx).some((o) => !typesOf(o).includes('AggregateOffer')),
        required: [
            'name',
            'image',
            anyOf('offers.price', 'offers.price', 'offers.priceSpecification.price', 'hasVariant.offers.price'),
            anyOf('offers.priceCurrency', 'offers.priceCurrency', 'offers.priceSpecification.priceCurrency', 'hasVariant.offers.priceCurrency'),
        ],
        recommended: [
            'description',
            'brand.name',
            anyOf('a product identifier (gtin, mpn or sku)', 'gtin', 'gtin8', 'gtin12', 'gtin13', 'gtin14', 'isbn', 'mpn', 'sku'),
            'offers.availability',
        ],
        extra: (node, ctx) => {
            const findings: Finding[] = [];
            for (const offer of offersOf(node, ctx)) {
                for (const price of ctx.get(offer, 'price')) {
                    if (Number(price) === 0) {
                        findings.push({
                            ruleId: 'schema/zero-price',
                            severity: 'error',
                            message: 'Merchant listings need a price above zero.',
                            path: 'offers.price',
                        });
                    }
                }
            }
            const policies = ['shippingDetails', 'hasMerchantReturnPolicy'].filter((p) => !ctx.get(node, `offers.${p}`).length);
            if (policies.length) {
                findings.push({
                    ruleId: 'schema/offer-policies',
                    severity: 'info',
                    message: `No ${policies.join(' or ')} on the offer. That's fine if you define them once on your Organization or in Merchant Center.`,
                });
            }
            return findings;
        },
    },

    /* ---- reviews ---- */
    {
        feature: 'Review snippet',
        docs: `${DOCS}review-snippet`,
        matches: (t) => t.includes('Review') || t.includes('CriticReview') || t.includes('EmployerReview'),
        required: ['author', 'author.name', 'reviewRating.ratingValue', 'itemReviewed', 'itemReviewed.name'],
        recommended: ['datePublished'],
        extra: (node, ctx) => itemReviewedCheck(node, ctx),
    },
    {
        feature: 'Review snippet',
        docs: `${DOCS}review-snippet`,
        matches: (t) => t.includes('AggregateRating'),
        required: ['itemReviewed', 'itemReviewed.name', 'ratingValue', anyOf('ratingCount or reviewCount', 'ratingCount', 'reviewCount')],
        extra: (node, ctx) => itemReviewedCheck(node, ctx),
    },

    /* ---- content ---- */
    {
        feature: 'Article',
        docs: `${DOCS}article`,
        matches: has(ARTICLE),
        recommended: ['headline', 'image', 'datePublished', 'dateModified', 'author.name'],
    },
    {
        feature: 'Breadcrumb',
        docs: `${DOCS}breadcrumb`,
        matches: (t) => t.includes('BreadcrumbList'),
        note: 'Breadcrumbs only show on desktop results.',
        required: ['itemListElement'],
        extra: (node, ctx) => {
            const findings: Finding[] = [];
            const elements = ctx.get(node, 'itemListElement').filter(isPlainObject);
            elements.forEach((el, i) => {
                const where = `itemListElement[${i}]`;
                const position = ctx.get(el, 'position')[0];
                if (position === undefined)
                    findings.push({ ruleId: 'schema/breadcrumb-position', severity: 'error', message: 'ListItem needs a position.', path: where });
                else if (!Number.isInteger(Number(position)))
                    findings.push({ ruleId: 'schema/breadcrumb-position', severity: 'error', message: 'position must be a whole number.', path: where });
                if (!ctx.get(el, 'name').length && !ctx.get(el, 'item.name').length) {
                    findings.push({ ruleId: 'schema/breadcrumb-name', severity: 'error', message: 'ListItem needs a name.', path: where });
                }
                const isLast = i === elements.length - 1;
                const item = ctx.get(el, 'item')[0];
                const itemUrl = typeof item === 'string' ? item : isPlainObject(item) ? (item['@id'] ?? item.url) : undefined;
                if (!itemUrl && !isLast)
                    findings.push({
                        ruleId: 'schema/breadcrumb-url',
                        severity: 'error',
                        message: 'ListItem needs an item URL (only the last one may omit it).',
                        path: where,
                    });
            });
            return findings;
        },
    },
    {
        feature: 'Event',
        docs: `${DOCS}event`,
        matches: has(EVENT),
        required: ['name', 'startDate', 'location'],
        recommended: ['description', 'endDate', 'eventStatus', 'image', 'offers', 'organizer', 'performer'],
        extra: (node, ctx) => {
            const findings: Finding[] = [];
            const locations = ctx.get(node, 'location');
            const physical = locations.filter((l) => isPlainObject(l) && !typesOf(l).includes('VirtualLocation'));
            if (locations.length && !physical.length) {
                findings.push({
                    ruleId: 'schema/event-online-only',
                    severity: 'error',
                    message: "Online-only events aren't eligible. Since June 2025, Google's event experience needs a physical location.",
                    path: 'location',
                });
            }
            for (const place of physical) {
                if (!ctx.get(place, 'address').length)
                    findings.push({
                        ruleId: 'schema/event-address',
                        severity: 'error',
                        message: 'The event location needs an address.',
                        path: 'location.address',
                    });
            }
            const start = ctx.get(node, 'startDate')[0];
            const end = ctx.get(node, 'endDate')[0];
            if (typeof start === 'string' && typeof end === 'string' && Date.parse(end) < Date.parse(start)) {
                findings.push({ ruleId: 'schema/event-dates', severity: 'error', message: 'endDate is before startDate.', path: 'endDate' });
            }
            return findings;
        },
    },
    {
        feature: 'Local business',
        docs: `${DOCS}local-business`,
        matches: (t) => isLocalBusiness(t),
        note: 'Google takes most local details from your Business Profile; this markup supports it.',
        required: ['name', 'address'],
        recommended: ['telephone', 'url', 'geo', 'openingHoursSpecification'],
        extra: (node, ctx) => selfServingReviews(node, ctx),
    },
    {
        feature: 'Organization',
        docs: `${DOCS}organization`,
        matches: (t) => t.some((x) => ORGANIZATION.has(x)) && !isLocalBusiness(t),
        note: 'No dedicated rich result. Google uses it for your logo and knowledge panel details.',
        recommended: ['name', 'url', 'logo'],
        extra: (node, ctx) => selfServingReviews(node, ctx),
    },
    {
        feature: 'Recipe',
        docs: `${DOCS}recipe`,
        matches: (t) => t.includes('Recipe'),
        required: ['name', 'image'],
        recommended: ['author', 'datePublished', 'description', 'recipeIngredient', 'recipeInstructions', 'totalTime', 'recipeYield', 'aggregateRating'],
    },
    {
        feature: 'Video',
        docs: `${DOCS}video`,
        matches: (t) => t.includes('VideoObject'),
        required: ['name', 'thumbnailUrl', 'uploadDate'],
        recommended: ['description', anyOf('contentUrl or embedUrl', 'contentUrl', 'embedUrl'), 'duration'],
    },
    {
        feature: 'Job posting',
        docs: `${DOCS}job-posting`,
        matches: (t) => t.includes('JobPosting'),
        required: [
            'title',
            'description',
            'datePosted',
            'hiringOrganization',
            anyOf('jobLocation (or applicantLocationRequirements for remote jobs)', 'jobLocation', 'applicantLocationRequirements'),
        ],
        recommended: ['validThrough', 'employmentType', 'baseSalary', 'identifier'],
    },
    {
        feature: 'Software app',
        docs: `${DOCS}software-app`,
        matches: has(SOFTWARE),
        required: [
            'name',
            anyOf('offers.price', 'offers.price', 'offers.priceSpecification.price'),
            anyOf('aggregateRating or review', 'aggregateRating', 'review'),
        ],
        recommended: ['applicationCategory', 'operatingSystem'],
    },
    {
        feature: 'Profile page',
        docs: `${DOCS}profile-page`,
        matches: (t) => t.includes('ProfilePage'),
        required: ['mainEntity', 'mainEntity.name'],
        recommended: ['mainEntity.image', 'dateModified'],
    },
    {
        feature: 'Discussion forum',
        docs: `${DOCS}discussion-forum`,
        matches: (t) => t.includes('DiscussionForumPosting') || t.includes('SocialMediaPosting'),
        required: ['author', 'author.name', 'datePublished', anyOf('text, image or video', 'text', 'image', 'video')],
        recommended: ['url', 'author.url'],
    },
    {
        feature: 'Q&A',
        docs: `${DOCS}qapage`,
        matches: (t) => t.includes('QAPage'),
        required: [
            'mainEntity',
            'mainEntity.name',
            'mainEntity.answerCount',
            anyOf('mainEntity.acceptedAnswer or suggestedAnswer', 'mainEntity.acceptedAnswer', 'mainEntity.suggestedAnswer'),
        ],
    },
    {
        feature: 'Site name',
        docs: 'https://developers.google.com/search/docs/appearance/site-names',
        matches: (t) => t.includes('WebSite'),
        note: 'Only read from the home page.',
        required: ['name', 'url'],
        recommended: ['alternateName'],
        extra: (node, ctx) =>
            ctx.get(node, 'potentialAction').some((a) => typesOf(a).includes('SearchAction'))
                ? [
                      {
                          ruleId: 'schema/sitelinks-searchbox',
                          severity: 'info',
                          message: 'The sitelinks search box was retired in November 2024, so potentialAction SearchAction is no longer used.',
                          path: 'potentialAction',
                      },
                  ]
                : [],
    },
];

function itemReviewedCheck(node: Obj, ctx: Ctx): Finding[] {
    const reviewed = ctx.get(node, 'itemReviewed').filter(isPlainObject);
    const unsupported = reviewed.filter((r) => typesOf(r).length && !typesOf(r).some((t) => REVIEWABLE.has(t) || isLocalBusiness([t])));
    return unsupported.map((r) => ({
        ruleId: 'schema/review-target',
        severity: 'error' as const,
        message: `Review snippets don't support reviews of ${typesOf(r).join('/')}.`,
        path: 'itemReviewed',
    }));
}

function selfServingReviews(node: Obj, ctx: Ctx): Finding[] {
    if (!ctx.get(node, 'aggregateRating').length && !ctx.get(node, 'review').length) return [];
    return [
        {
            ruleId: 'schema/self-serving-reviews',
            severity: 'info',
            message: "Google doesn't show review stars for reviews a business publishes about itself on its own site.",
            path: 'aggregateRating',
        },
    ];
}

/* ------------------------------------------------------------------ */
/* Value checks (every node, every feature)                            */
/* ------------------------------------------------------------------ */

const ENUMS: Record<string, { label: string; values: Set<string> }> = {
    availability: {
        label: 'ItemAvailability',
        values: set(
            'BackOrder',
            'Discontinued',
            'InStock',
            'InStoreOnly',
            'LimitedAvailability',
            'MadeToOrder',
            'OnlineOnly',
            'OutOfStock',
            'PreOrder',
            'PreSale',
            'Reserved',
            'SoldOut',
        ),
    },
    itemCondition: { label: 'OfferItemCondition', values: set('NewCondition', 'UsedCondition', 'RefurbishedCondition', 'DamagedCondition') },
    eventStatus: { label: 'EventStatusType', values: set('EventScheduled', 'EventCancelled', 'EventPostponed', 'EventRescheduled', 'EventMovedOnline') },
    eventAttendanceMode: {
        label: 'EventAttendanceModeEnumeration',
        values: set('OfflineEventAttendanceMode', 'OnlineEventAttendanceMode', 'MixedEventAttendanceMode'),
    },
};
const PRICE_KEYS = set('price', 'lowPrice', 'highPrice');
const CURRENCY_KEYS = set('priceCurrency', 'currency');
const DATE_KEYS = set(
    'datePublished',
    'dateModified',
    'dateCreated',
    'uploadDate',
    'startDate',
    'endDate',
    'priceValidUntil',
    'datePosted',
    'validThrough',
    'validFrom',
    'expires',
);
const TIMEZONE_KEYS = set('datePublished', 'dateModified', 'startDate', 'endDate', 'uploadDate');
const URL_KEYS = set('url', 'image', 'logo', 'thumbnailUrl', 'contentUrl', 'embedUrl', 'sameAs', 'item', 'acquireLicensePage');
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

const isNumeric = (v: unknown) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()));

function checkValues(value: unknown, path: string, findings: Finding[], ctx: Ctx, depth = 0): void {
    if (depth > 12) return;
    if (Array.isArray(value)) {
        value.forEach((v, i) => checkValues(v, value.length > 1 ? `${path}[${i}]` : path, findings, ctx, depth + 1));
        return;
    }
    if (!isPlainObject(value) || isRef(value)) return;

    const types = typesOf(value);
    if (types.includes('AggregateRating') || types.includes('Rating') || types.includes('EmployerAggregateRating')) {
        checkRating(value, path, findings, types.includes('Rating') ? false : true);
    }
    if (types.includes('Review') && depth > 0) {
        if (!isPresent(value.author))
            findings.push({
                ruleId: 'schema/review-author',
                severity: 'error',
                message: 'Review needs an author (a Person or Organization with a name).',
                path,
            });
        if (!isPresent(ctx.get(value, 'reviewRating.ratingValue')[0]))
            findings.push({ ruleId: 'schema/review-rating', severity: 'warning', message: 'Review has no reviewRating.ratingValue.', path });
    }

    for (const [key, v] of Object.entries(value)) {
        if (key.startsWith('@')) continue;
        const p = path ? `${path}.${key}` : key;
        for (const leaf of asList(v)) {
            if (typeof leaf === 'string' || typeof leaf === 'number') checkLeaf(key, leaf, p, findings, ctx);
        }
        if (typeof v === 'object' && v !== null) checkValues(v, p, findings, ctx, depth + 1);
    }
}

function checkLeaf(key: string, value: string | number, path: string, findings: Finding[], ctx: Ctx): void {
    const text = String(value).trim();
    if (PRICE_KEYS.has(key)) {
        if (!isNumeric(value)) {
            findings.push({
                ruleId: 'schema/invalid-price',
                severity: 'error',
                message: `"${truncate(text, 30)}" isn't a valid ${key}. Use a plain number with a dot for decimals, like 19.99 (no currency symbols or thousands separators).`,
                path,
            });
        } else if (Number(value) < 0) {
            findings.push({ ruleId: 'schema/invalid-price', severity: 'error', message: `${key} can't be negative.`, path });
        }
    } else if (CURRENCY_KEYS.has(key)) {
        if (!/^[A-Z]{3}$/.test(text)) {
            findings.push({
                ruleId: 'schema/invalid-currency',
                severity: 'error',
                message: `"${truncate(text, 20)}" isn't a three-letter ISO 4217 currency code like GBP or USD.`,
                path,
            });
        }
    } else if (ENUMS[key]) {
        const short = text.replace(SCHEMA_PREFIX, '');
        if (!ENUMS[key].values.has(short)) {
            findings.push({
                ruleId: 'schema/invalid-value',
                severity: 'error',
                message: `"${truncate(text, 40)}" isn't a valid ${ENUMS[key].label} value (e.g. https://schema.org/${[...ENUMS[key].values][0]}).`,
                path,
            });
        }
    } else if (DATE_KEYS.has(key)) {
        if (!ISO_DATE.test(text) || Number.isNaN(Date.parse(text.length === 10 ? `${text}T00:00:00Z` : text))) {
            findings.push({
                ruleId: 'schema/invalid-date',
                severity: 'error',
                message: `"${truncate(text, 30)}" isn't an ISO 8601 date (e.g. 2026-10-14 or 2026-10-14T09:30:00+01:00).`,
                path,
            });
            return;
        }
        if (TIMEZONE_KEYS.has(key) && text.includes('T') && !/(Z|[+-]\d{2}:?\d{2})$/.test(text)) {
            findings.push({ ruleId: 'schema/date-timezone', severity: 'info', message: `${key} has a time but no timezone, so Google has to guess it.`, path });
        }
        const day = text.slice(0, 10);
        if (key === 'priceValidUntil' && day < ctx.today) {
            findings.push({
                ruleId: 'schema/price-expired',
                severity: 'warning',
                message: `priceValidUntil (${day}) is in the past, so the product snippet may not show.`,
                path,
            });
        } else if (key === 'validThrough' && day < ctx.today) {
            findings.push({
                ruleId: 'schema/offer-expired',
                severity: 'warning',
                message: `validThrough (${day}) is in the past; the offer or job has expired.`,
                path,
            });
        }
    } else if (URL_KEYS.has(key) && typeof value === 'string') {
        if (/^(data|javascript):/i.test(text)) {
            findings.push({
                ruleId: 'schema/invalid-url',
                severity: 'warning',
                message: `${key} uses a ${text.split(':')[0]}: URL. Use a normal https URL.`,
                path,
            });
        } else if (!/^https?:\/\//i.test(text) && !(key === 'item' && text.startsWith('#'))) {
            findings.push({
                ruleId: 'schema/relative-url',
                severity: 'warning',
                message: `${key} "${truncate(text, 40)}" isn't an absolute URL. Use the full https:// address.`,
                path,
            });
        }
    }
}

function checkRating(node: Obj, path: string, findings: Finding[], aggregate: boolean): void {
    const where = path || undefined;
    const value = node.ratingValue;
    if (value === undefined) {
        findings.push({ ruleId: 'schema/rating-value', severity: 'error', message: 'Rating needs a ratingValue.', path: where });
    } else if (!isNumeric(value)) {
        findings.push({
            ruleId: 'schema/rating-value',
            severity: 'error',
            message: `ratingValue "${truncate(String(value), 20)}" isn't a number.`,
            path: where,
        });
    } else {
        const best = isNumeric(node.bestRating) ? Number(node.bestRating) : 5;
        const worst = isNumeric(node.worstRating) ? Number(node.worstRating) : 1;
        const v = Number(value);
        if (v > best || v < worst) {
            findings.push({
                ruleId: 'schema/rating-value',
                severity: 'error',
                message: `ratingValue ${v} is outside the scale ${worst}–${best}. Set bestRating/worstRating if you use a different scale.`,
                path: where,
            });
        }
    }
    if (aggregate) {
        const counts = [node.ratingCount, node.reviewCount].filter((c) => c !== undefined);
        if (!counts.length)
            findings.push({ ruleId: 'schema/rating-count', severity: 'error', message: 'AggregateRating needs ratingCount or reviewCount.', path: where });
        else if (counts.some((c) => !isNumeric(c) || Number(c) <= 0)) {
            findings.push({ ruleId: 'schema/rating-count', severity: 'error', message: 'ratingCount/reviewCount must be a positive number.', path: where });
        }
    }
}

/* ------------------------------------------------------------------ */
/* Running the checks                                                  */
/* ------------------------------------------------------------------ */

const describe = (r: Requirement) => (typeof r === 'string' ? r : r.label);
/** The path to add. Where there is a choice, one that doesn't need customer reviews. */
const pathToAdd = (r: Requirement) => (typeof r === 'string' ? r : (r.any.find((p) => !/^(review|aggregateRating)$/.test(p)) ?? r.any[0]));

function runFeature(spec: FeatureSpec, node: Obj, ctx: Ctx): FeatureCheck {
    const base = { feature: spec.feature, docsUrl: spec.docs, note: spec.note };
    if (spec.status === 'retired') return { ...base, status: 'retired', findings: [] };

    const satisfied = (r: Requirement) => (typeof r === 'string' ? [r] : r.any).some((p) => ctx.get(node, p).length > 0);
    const findings: Finding[] = [];
    const missingRequired = (spec.required ?? []).filter((r) => !satisfied(r));
    if (missingRequired.length) {
        findings.push({
            ruleId: 'schema/missing-required',
            severity: 'error',
            message: `Missing required ${missingRequired.map(describe).join(', ')}.`,
            missing: missingRequired.map(pathToAdd),
        });
    }
    const missingRecommended = (spec.recommended ?? []).filter((r) => !satisfied(r));
    if (missingRecommended.length) {
        findings.push({
            ruleId: 'schema/missing-recommended',
            severity: 'warning',
            message: `Missing recommended ${missingRecommended.map(describe).join(', ')}.`,
            missing: missingRecommended.map(pathToAdd),
        });
    }
    findings.push(...(spec.extra?.(node, ctx) ?? []));

    let status: EligibilityStatus = findings.some((f) => f.severity === 'error')
        ? 'invalid'
        : findings.some((f) => f.severity === 'warning')
          ? 'warnings'
          : 'eligible';
    if (spec.status === 'limited' && status !== 'invalid') status = 'limited';
    return { ...base, status, findings };
}

function dedupe(findings: Finding[]): Finding[] {
    const seen = new Set<string>();
    return findings.filter((f) => {
        const key = `${f.severity}|${f.message}|${f.path ?? ''}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/**
 * Validates every item in place (sets item.validation) and returns page-level issues
 * plus each item's findings as Issues for the Issues tab.
 */
export function validateSchema(items: SchemaItem[], today = new Date().toISOString().slice(0, 10), baseUrl = ''): Issue[] {
    const index = new GraphIndex(items, baseUrl);
    const ctx: Ctx = { index, get: (node, path) => valuesAt(node, path, index), today };
    const issues: Issue[] = [];

    for (const item of items) {
        const types = item.types.length ? item.types : typesOf(item.data);
        const features = FEATURES.filter((spec) => spec.matches(types, item.data))
            .filter((spec) => !spec.appliesIf || spec.appliesIf(item.data, ctx))
            .map((spec) => runFeature(spec, item.data, ctx));
        const findings: Finding[] = [];
        checkValues(item.data, '', findings, ctx);
        const validation: SchemaValidation = { features, findings: dedupe(findings) };
        item.validation = validation;

        const location = item.line ? `${item.source}, line ${item.line}` : item.source;
        for (const feature of features) {
            if (feature.status === 'retired') {
                issues.push({ ruleId: 'schema/retired-feature', severity: 'info', area: 'schema', message: `${types.join('/')}: ${feature.note}`, location });
                continue;
            }
            for (const f of feature.findings) {
                issues.push({
                    ruleId: f.ruleId,
                    severity: f.severity,
                    area: 'schema',
                    message: `${feature.feature}: ${f.message}`,
                    docsUrl: feature.docsUrl,
                    location: f.path ? `${location} › ${f.path}` : location,
                });
            }
        }
        for (const f of validation.findings) {
            issues.push({
                ruleId: f.ruleId,
                severity: f.severity,
                area: 'schema',
                message: f.message,
                location: f.path ? `${location} › ${f.path}` : location,
            });
        }
    }

    issues.push(...pageChecks(items, ctx));
    return issues;
}

/** Checks that need the whole page: unresolved references, duplicate or conflicting products. */
function pageChecks(items: SchemaItem[], ctx: Ctx): Issue[] {
    const issues: Issue[] = [];

    const missingRefs = new Set<string>();
    const walk = (v: unknown, depth: number) => {
        if (depth > 25) return;
        if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1));
        else if (isRef(v)) {
            if (!ctx.index.has(refId(v))) missingRefs.add(refId(v));
        } else if (isPlainObject(v)) Object.values(v).forEach((x) => walk(x, depth + 1));
    };
    items.forEach((item) => walk(item.data, 0));
    for (const id of missingRefs) {
        issues.push({
            ruleId: 'schema/undefined-reference',
            severity: 'info',
            area: 'schema',
            message: `"${truncate(id, 80)}" is referenced but not defined on this page. Search engines don't follow references to other pages, so its details aren't used.`,
        });
    }

    const products = items.filter((i) => i.types.some((t) => PRODUCT.has(t)) && !i.types.includes('ProductGroup'));
    const priceOf = (item: SchemaItem) => {
        const price = ctx.get(item.data, 'offers.price')[0] ?? ctx.get(item.data, 'offers.lowPrice')[0];
        const currency = ctx.get(item.data, 'offers.priceCurrency')[0];
        return price === undefined ? undefined : `${price}${currency ? ` ${currency}` : ''}`;
    };
    const keyOf = (item: SchemaItem) =>
        String(item.data['@id'] ?? ctx.get(item.data, 'sku')[0] ?? ctx.get(item.data, 'name')[0] ?? '')
            .trim()
            .toLowerCase();

    const groups = new Map<string, SchemaItem[]>();
    for (const p of products) {
        const key = keyOf(p);
        if (!key) continue;
        groups.set(key, [...(groups.get(key) ?? []), p]);
    }
    for (const group of groups.values()) {
        const prices = new Map(group.map((p) => [priceOf(p), p] as const));
        prices.delete(undefined);
        if (prices.size > 1) {
            const detail = [...prices.entries()].map(([price, p]) => `${price} in ${p.source}`).join(', ');
            issues.push({
                ruleId: 'schema/conflicting-prices',
                severity: 'warning',
                area: 'schema',
                message: `The same product is marked up more than once with different prices (${detail}). Google may pick either; keep one source of truth.`,
            });
        }
    }
    const distinct = groups.size;
    if (distinct > 1) {
        issues.push({
            ruleId: 'schema/several-products',
            severity: 'info',
            area: 'schema',
            message: `${distinct} different products are marked up. Product rich results only support pages about a single product (or its variants); category pages rarely qualify.`,
        });
    }
    return issues;
}
