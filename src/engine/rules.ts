/**
 * Every problem the checks can report. IDs are stable: use them to group, filter or export findings.
 * A finding carries its own evidence (message, path, location, snippet); what to do about it lives here.
 */

export const DOCS = {
    GA4_NAMES: 'https://support.google.com/analytics/answer/13316687',
    GA4_LIMITS: 'https://support.google.com/analytics/answer/9267744',
    GA4_EVENTS: 'https://developers.google.com/analytics/devguides/collection/ga4/reference/events',
    GA4_ECOMMERCE: 'https://developers.google.com/analytics/devguides/collection/ga4/ecommerce',
    PII: 'https://support.google.com/analytics/answer/6366371',
    ENHANCED_CONVERSIONS: 'https://support.google.com/google-ads/answer/9888656',
    CONSENT: 'https://developers.google.com/tag-platform/security/guides/consent',
    CONSENT_OVERVIEW: 'https://developers.google.com/tag-platform/security/concepts/consent-mode',
    UA: 'https://support.google.com/analytics/answer/11583528',
    TRIGGERS: 'https://support.google.com/tagmanager/answer/7679316',
    REDIRECTS: 'https://developers.google.com/search/docs/crawling-indexing/301-redirects',
    SD_INTRO: 'https://developers.google.com/search/docs/appearance/structured-data/intro-structured-data',
    SD_POLICIES: 'https://developers.google.com/search/docs/appearance/structured-data/sd-policies',
    SD_JS: 'https://developers.google.com/search/docs/appearance/structured-data/generate-structured-data-with-javascript',
    TITLES: 'https://developers.google.com/search/docs/appearance/title-link',
    SNIPPETS: 'https://developers.google.com/search/docs/appearance/snippet',
    CANONICAL: 'https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls',
    ROBOTS_META: 'https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag',
    ROBOTS_TXT: 'https://developers.google.com/search/docs/crawling-indexing/robots/intro',
    HREFLANG: 'https://developers.google.com/search/docs/specialty/international/localized-versions',
    JS_SEO: 'https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics',
    SPAM: 'https://developers.google.com/search/docs/essentials/spam-policies',
    ADS_CONVERSIONS: 'https://support.google.com/tagmanager/answer/6105160',
    ADS_VALUES: 'https://support.google.com/google-ads/answer/6095947',
    ADS_TRANSACTION_ID: 'https://support.google.com/google-ads/answer/6386790',
    CONVERSION_LINKER: 'https://support.google.com/tagmanager/answer/7549390',
    AUTO_TAGGING: 'https://support.google.com/google-ads/answer/3095550',
    REVIEWS: 'https://developers.google.com/search/docs/appearance/structured-data/review-snippet',
} as const;

export interface Rule {
    title: string;
    /** What to do about it. Left out when there is nothing to fix, or the message already says how. */
    fix?: string;
    docs?: string;
}

const RULE_LIST = {
    /* fetch */
    'fetch/blocked': { title: 'The site blocked the scan', fix: 'Copy the page source from your own browser and use Paste HTML.' },
    'fetch/http-error': { title: 'Page returned an error status', fix: 'Check the URL, then scan the working page.' },
    'fetch/no-page-url': { title: 'No page URL', fix: 'Enter the page URL so relative links can be resolved.' },
    'fetch/not-googlebot': { title: 'Not fetched as Googlebot' },
    'fetch/pasted-challenge': { title: 'Pasted HTML is a challenge page', fix: 'Wait for the real page to load in your browser, then copy its source again.' },
    'fetch/public-proxy': { title: 'Fetched through a public proxy' },
    'fetch/redirect': { title: 'Page redirects', fix: 'Link straight to the final URL.', docs: DOCS.REDIRECTS },
    'fetch/redirected': { title: 'Page redirects', docs: DOCS.REDIRECTS },
    'fetch/truncated': { title: 'Page was cut off' },

    /* seo */
    'seo/noindex': { title: 'Page is hidden from Google', fix: 'Remove noindex if this page should appear in search.', docs: DOCS.ROBOTS_META },
    'seo/noindex-by-javascript': { title: 'JavaScript changes indexing', fix: 'Set the robots tag once, in the page source.', docs: DOCS.JS_SEO },
    'seo/nofollow': { title: 'Links are not followed', fix: 'Remove nofollow from the robots tag.', docs: DOCS.ROBOTS_META },
    'seo/blocked-by-robots': { title: 'Google is blocked from crawling the page', fix: 'Remove or narrow the robots.txt rule shown.', docs: DOCS.ROBOTS_TXT },
    'seo/robots-unavailable': { title: 'robots.txt is failing', fix: 'Make robots.txt return HTTP 200, or 404 if you have no rules.', docs: DOCS.ROBOTS_TXT },
    'seo/title-missing': { title: 'No page title', fix: 'Add a title that says what the page offers.', docs: DOCS.TITLES },
    'seo/title-repeated': { title: 'Several page titles', fix: 'Keep one title tag.', docs: DOCS.TITLES },
    'seo/title-long': { title: 'Long page title', fix: 'Put the important words first.', docs: DOCS.TITLES },
    'seo/description-missing': { title: 'No meta description', fix: 'Add a sentence or two that would make someone click.', docs: DOCS.SNIPPETS },
    'seo/description-repeated': { title: 'Several meta descriptions', fix: 'Keep one.', docs: DOCS.SNIPPETS },
    'seo/canonical-missing': { title: 'No canonical link', fix: 'Add a canonical link to the address you want shown.', docs: DOCS.CANONICAL },
    'seo/canonical-conflict': { title: 'Conflicting canonical links', fix: 'Keep one canonical link.', docs: DOCS.CANONICAL },
    'seo/canonical-in-body': { title: 'Canonical link is in the wrong place', fix: 'Move it into the <head>.', docs: DOCS.CANONICAL },
    'seo/canonical-relative': { title: 'Canonical link is not a full address', fix: 'Use the full address, starting https://.', docs: DOCS.CANONICAL },
    'seo/canonical-elsewhere': {
        title: 'Canonical points to another page',
        fix: 'Correct it if this page should appear in search itself.',
        docs: DOCS.CANONICAL,
    },
    'seo/hreflang-invalid': { title: 'Invalid language code', fix: 'Use codes like en, en-GB or x-default.', docs: DOCS.HREFLANG },
    'seo/hreflang-relative': { title: 'Language link is not a full address', fix: 'Use full addresses, starting https://.', docs: DOCS.HREFLANG },
    'seo/hreflang-self': { title: 'Language links leave out this page', fix: 'Include this page in its own hreflang set.', docs: DOCS.HREFLANG },
    'seo/hreflang-conflict': { title: 'Conflicting language links', fix: 'Keep one address per language.', docs: DOCS.HREFLANG },
    'seo/h1-missing': { title: 'No main heading', fix: 'Add an h1 that says what the page is about.' },
    'seo/h1-several': { title: 'Several main headings' },
    'seo/viewport-missing': { title: 'Not set up for phones', fix: 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.' },
    'seo/lang-missing': { title: 'Page language not stated', fix: 'Add lang to the <html> tag, for example lang="en-GB".' },
    'seo/social-missing': { title: 'Sharing details missing', fix: 'Add og:title and og:image.' },
    'seo/social-image-relative': { title: 'Sharing image is not a full address', fix: 'Use the full image address.' },
    'seo/changed-by-javascript': { title: 'JavaScript changes the page details', fix: 'Put the final values in the page source.', docs: DOCS.JS_SEO },
    'seo/googlebot-differs': { title: 'Google sees a different page', fix: 'Serve Googlebot the same content as visitors.', docs: DOCS.SPAM },
    'seo/googlebot-not-compared': { title: "Googlebot's version not compared" },

    /* schema */
    'schema/added-by-javascript': { title: 'Structured data added by JavaScript', fix: 'Put the markup in the initial HTML if you can.', docs: DOCS.SD_JS },
    'schema/aggregate-offer': { title: 'Uses AggregateOffer', fix: 'Use Offer if this page sells the product.' },
    'schema/breadcrumb-name': { title: 'Breadcrumb has no name', fix: 'Add a name to every item.' },
    'schema/breadcrumb-position': { title: 'Breadcrumb position problem', fix: 'Number the items 1, 2, 3.' },
    'schema/breadcrumb-url': { title: 'Breadcrumb has no URL', fix: 'Add an item URL to every item except the last.' },
    'schema/conflicting-prices': { title: 'Conflicting product prices', fix: 'Keep one source of structured data for the product.' },
    'schema/data-vocabulary': { title: 'Uses data-vocabulary.org', fix: 'Switch to schema.org types.', docs: DOCS.SD_POLICIES },
    'schema/date-timezone': { title: 'Time without a timezone', fix: 'Add the offset, like +01:00.' },
    'schema/empty-block': { title: 'Empty JSON-LD block', fix: 'Remove the block or fill it in.' },
    'schema/event-address': { title: 'Event location has no address', fix: 'Add address to the location.' },
    'schema/event-dates': { title: 'Event ends before it starts', fix: 'Correct startDate or endDate.' },
    'schema/event-online-only': { title: 'Online-only event' },
    'schema/injected-by-gtm': { title: 'Structured data injected by GTM', fix: 'Add the JSON-LD to the page template instead.', docs: DOCS.SD_JS },
    'schema/invalid-currency': { title: 'Invalid currency', fix: 'Use a three-letter code, like GBP.' },
    'schema/invalid-date': { title: 'Invalid date', fix: 'Use a date like 2026-10-14.' },
    'schema/invalid-json': { title: 'Invalid JSON-LD', fix: 'Fix the JSON syntax at the point shown.', docs: DOCS.SD_POLICIES },
    'schema/invalid-price': { title: 'Invalid price' },
    'schema/invalid-url': { title: 'Unusable URL' },
    'schema/invalid-value': { title: 'Invalid schema.org value', fix: 'Use one of the values schema.org lists for this property.' },
    'schema/missing-context': { title: 'Missing @context', fix: 'Add "@context": "https://schema.org".', docs: DOCS.SD_INTRO },
    'schema/missing-recommended': { title: 'Missing recommended properties', fix: 'Add the properties listed where you have the data.' },
    'schema/missing-required': { title: 'Missing required properties', fix: 'Add the properties listed.' },
    'schema/missing-type': { title: 'Entity has no type', fix: 'Add an @type.', docs: DOCS.SD_INTRO },
    'schema/none': { title: 'No structured data', fix: 'Add JSON-LD for the main thing the page is about.', docs: DOCS.SD_INTRO },
    'schema/not-an-object': { title: 'Unexpected value in JSON-LD', fix: 'Remove the value or replace it with an object.' },
    'schema/offer-currency': { title: 'Offer has no currency', fix: 'Add priceCurrency, for example GBP.' },
    'schema/offer-expired': { title: 'Offer or job has expired', fix: 'Update validThrough, or remove the markup.' },
    'schema/offer-policies': {
        title: 'No shipping or returns policy on the offer',
        fix: 'Define the policies once on your Organization or in Merchant Center.',
    },
    'schema/offer-price': { title: 'Offer has no price', fix: 'Add the price to the offer.' },
    'schema/offer-recommended': { title: 'Offer is missing recommended properties', fix: 'Add the properties listed.' },
    'schema/offers-without-reviews': { title: 'Offers without reviews', fix: 'Add review or aggregateRating if customers can review the product.' },
    'schema/other-context': { title: 'Not a schema.org @context', fix: 'Use "@context": "https://schema.org".', docs: DOCS.SD_INTRO },
    'schema/other-vocabulary': { title: 'RDFa in other vocabularies' },
    'schema/price-expired': { title: 'Price has expired', fix: 'Update or remove priceValidUntil.' },
    'schema/rating-count': { title: 'Rating count problem', fix: 'Add the number of ratings or reviews.', docs: DOCS.REVIEWS },
    'schema/rating-value': { title: 'Rating value problem', fix: 'Add a numeric ratingValue within the scale.', docs: DOCS.REVIEWS },
    'schema/relative-url': { title: 'Relative URL' },
    'schema/repaired-json': { title: 'Invalid JSON-LD', fix: 'Fix the JSON syntax. Generating it with a JSON encoder avoids this.', docs: DOCS.SD_POLICIES },
    'schema/retired-feature': { title: 'Rich result retired by Google' },
    'schema/review-author': { title: 'Review has no author', fix: 'Add an author with a name.', docs: DOCS.REVIEWS },
    'schema/review-rating': { title: 'Review has no rating', fix: 'Add reviewRating.ratingValue.', docs: DOCS.REVIEWS },
    'schema/review-target': { title: 'Unsupported review target', fix: 'Review a type Google supports, such as Product or LocalBusiness.' },
    'schema/self-serving-reviews': { title: 'Reviews about your own business', docs: DOCS.REVIEWS },
    'schema/several-products': { title: 'Several products on one page', fix: 'Use Product markup on product pages only.' },
    'schema/sitelinks-searchbox': { title: 'Retired sitelinks search box', fix: 'You can remove the SearchAction.' },
    'schema/undefined-reference': { title: 'Reference to a missing entity', fix: 'Include the referenced entity on this page.' },
    'schema/untidy-json': { title: 'JSON-LD needed cleanup', fix: 'Output plain JSON inside the script tag.' },
    'schema/zero-price': { title: 'Price is zero', fix: 'Publish the real price.' },

    /* tracking */
    'tracking/gtag-unused': { title: 'gtag() is never called' },
    'tracking/runtime-values': { title: 'Values only known at runtime', fix: 'Turn on "Also run it in a real browser" to check them.' },
    'tracking/script-skipped': { title: 'Large script skipped' },
    'tracking/script-unparsable': { title: 'Script could not be parsed', fix: 'Check the script for syntax errors.' },
    'tracking/universal-analytics': { title: 'Universal Analytics code', fix: 'Remove the UA code.', docs: DOCS.UA },

    /* gtm */
    'gtm/event-without-trigger': { title: 'No trigger uses this event', fix: 'Add a trigger for the event, or remove the push.', docs: DOCS.TRIGGERS },
    'gtm/installed-twice': { title: 'GTM container installed more than once', fix: 'Keep one copy of the snippet.' },
    'gtm/paused-tags': { title: 'Paused tags in GTM', fix: 'Delete tags you no longer need, to keep the container small.' },
    'gtm/too-many-containers': { title: 'Many GTM containers', fix: 'Remove containers that are no longer used.' },
    'gtm/universal-analytics-tags': { title: 'Universal Analytics tags in GTM', fix: 'Delete the tags and publish the container.', docs: DOCS.UA },

    /* ga4 */
    'ga4/config-repeated': { title: 'gtag config runs more than once', fix: 'Keep one config call per ID.' },
    'ga4/configured-twice': { title: 'GA4 property configured twice', fix: 'Keep one: remove the gtag config from the page or the Google tag from GTM.' },
    'ga4/currency-format': { title: 'Invalid currency', fix: 'Use a three-letter uppercase code, like GBP.', docs: DOCS.GA4_ECOMMERCE },
    'ga4/currency-missing': { title: 'Currency missing', fix: 'Add currency, for example GBP.', docs: DOCS.GA4_ECOMMERCE },
    'ga4/ecommerce-missing': { title: 'No ecommerce data', fix: 'Add an ecommerce object with items.', docs: DOCS.GA4_ECOMMERCE },
    'ga4/ecommerce-not-cleared': {
        title: 'ecommerce not cleared first',
        fix: 'Push { ecommerce: null } before each ecommerce event.',
        docs: DOCS.GA4_ECOMMERCE,
    },
    'ga4/ecommerce-top-level': {
        title: 'Ecommerce data outside the ecommerce object',
        fix: 'Move the fields inside an ecommerce object.',
        docs: DOCS.GA4_ECOMMERCE,
    },
    'ga4/event-name-format': { title: 'Invalid event name', docs: DOCS.GA4_NAMES },
    'ga4/event-name-length': { title: 'Event name too long', fix: 'Shorten the name to 40 characters or fewer.', docs: DOCS.GA4_NAMES },
    'ga4/event-name-prefix': { title: 'Reserved event name prefix', fix: 'Choose a name without the prefix.', docs: DOCS.GA4_NAMES },
    'ga4/event-name-reserved': { title: 'Reserved event name', fix: 'Choose a different name.', docs: DOCS.GA4_NAMES },
    'ga4/event-name-similar': { title: 'Close to a recommended event name', fix: 'Use the exact recommended name.', docs: DOCS.GA4_EVENTS },
    'ga4/item-format': { title: 'Item is not an object', fix: 'Send each item as an object.', docs: DOCS.GA4_ECOMMERCE },
    'ga4/item-id-missing': { title: 'Item has no ID or name', fix: 'Add item_id or item_name.', docs: DOCS.GA4_ECOMMERCE },
    'ga4/item-parameters': { title: 'Too many custom item parameters', fix: 'Send fewer custom parameters.', docs: DOCS.GA4_LIMITS },
    'ga4/item-price': { title: 'Item price problem', fix: 'Send price as a plain number.', docs: DOCS.GA4_ECOMMERCE },
    'ga4/item-quantity': { title: 'Invalid quantity', fix: 'Send a whole number of 1 or more.', docs: DOCS.GA4_ECOMMERCE },
    'ga4/items-empty': { title: 'items is empty', fix: 'Include at least one item.', docs: DOCS.GA4_ECOMMERCE },
    'ga4/items-format': { title: 'items is not an array', fix: 'Send items as an array of objects.', docs: DOCS.GA4_ECOMMERCE },
    'ga4/items-missing': { title: 'No items', fix: 'Add the items array.', docs: DOCS.GA4_ECOMMERCE },
    'ga4/items-too-many': { title: 'Too many items', fix: 'Send fewer items per event.', docs: DOCS.GA4_LIMITS },
    'ga4/legacy-ecommerce': { title: 'Old ecommerce format', fix: 'Switch to GA4 events with ecommerce.items.', docs: DOCS.GA4_ECOMMERCE },
    'ga4/not-a-number': { title: 'Not a number', fix: 'Send a plain number, without currency symbols.', docs: DOCS.GA4_ECOMMERCE },
    'ga4/number-as-string': { title: 'Number sent as a string', docs: DOCS.GA4_ECOMMERCE },
    'ga4/parameter-name-length': { title: 'Parameter name too long', fix: 'Shorten the name to 40 characters or fewer.', docs: DOCS.GA4_LIMITS },
    'ga4/parameter-value-length': { title: 'Parameter value too long', fix: 'Shorten the value.', docs: DOCS.GA4_LIMITS },
    'ga4/too-many-parameters': { title: 'Too many parameters', fix: 'Send 25 parameters or fewer.', docs: DOCS.GA4_LIMITS },
    'ga4/transaction-id-missing': { title: 'No transaction ID', fix: 'Send the unique order number as transaction_id.', docs: DOCS.GA4_ECOMMERCE },
    'ga4/value-mismatch': {
        title: 'Value differs from the items total',
        fix: 'Send the sum of price × quantity, without shipping or tax.',
        docs: DOCS.GA4_ECOMMERCE,
    },
    'ga4/value-missing': { title: 'No value', fix: 'Add value: the sum of price × quantity.', docs: DOCS.GA4_ECOMMERCE },

    /* ads */
    'ads/label-missing': { title: 'Conversion has no label', fix: 'Copy the conversion label from Google Ads.', docs: DOCS.ADS_CONVERSIONS },
    'ads/value-missing': { title: 'Conversion sends no value', fix: 'Send the order value if it varies.', docs: DOCS.ADS_VALUES },
    'ads/currency-missing': { title: 'Conversion has no currency', fix: 'Send the currency, for example GBP.', docs: DOCS.ADS_VALUES },
    'ads/transaction-id-missing': { title: 'Conversion has no transaction ID', fix: 'Send the order number.', docs: DOCS.ADS_TRANSACTION_ID },
    'ads/configured-twice': { title: 'Conversion set up twice', fix: 'Keep it in one place.', docs: DOCS.ADS_CONVERSIONS },
    'ads/duplicate-conversion': { title: 'Conversion sent twice', fix: 'Make the tag fire once.', docs: DOCS.ADS_TRANSACTION_ID },
    'ads/no-click-storage': {
        title: 'Ad clicks are not remembered',
        fix: 'Add a Google tag or a Conversion Linker tag that fires on every page.',
        docs: DOCS.CONVERSION_LINKER,
    },
    'ads/enhanced-conversions-off': { title: 'Enhanced conversions look off', docs: DOCS.ENHANCED_CONVERSIONS },
    'ads/adsbot-blocked': {
        title: 'Google Ads is blocked from checking the page',
        fix: 'Remove the rule for AdsBot-Google from robots.txt.',
        docs: DOCS.ROBOTS_TXT,
    },
    'clickid/lost-in-redirect': { title: 'Redirect drops ad click IDs', fix: 'Keep the query string when redirecting.', docs: DOCS.AUTO_TAGGING },
    'clickid/removed-by-script': { title: 'Ad click IDs removed from the address', docs: DOCS.AUTO_TAGGING },
    'clickid/not-stored': {
        title: 'Ad click ID not saved',
        fix: "Check the vendor's tag fires on landing pages once cookies are accepted.",
        docs: DOCS.AUTO_TAGGING,
    },

    /* consent */
    'consent/vendor-after-reject': { title: 'Tags ignore a rejection', fix: 'Make the tag require consent.', docs: DOCS.CONSENT },
    'consent/granted-after-reject': {
        title: 'Google told consent was granted after a rejection',
        fix: 'Correct the consent update your banner sends when a visitor rejects.',
        docs: DOCS.CONSENT,
    },
    'consent/no-state-after-reject': {
        title: 'Google not told about a rejection',
        fix: 'Set up Consent Mode through your consent platform.',
        docs: DOCS.CONSENT,
    },
    'consent/cookies-after-reject': {
        title: 'Tracking cookies after a rejection',
        fix: 'Stop these tags setting cookies without consent.',
        docs: DOCS.CONSENT,
    },
    'consent/cookies-before-choice': { title: 'Tracking cookies set before the choice', fix: 'Make these tags wait for consent.', docs: DOCS.CONSENT },
    'consent/reject-respected': { title: 'Rejecting cookies works' },
    'consent/no-reject-button': { title: 'No reject button found', fix: 'Offer reject as prominently as accept.' },
    'consent/reject-not-tested': { title: 'Rejecting cookies not tested' },
    'consent/banner-not-answered': { title: 'Consent banner not answered' },
    'consent/cookieless-pings': {
        title: 'Cookieless pings',
        fix: 'No change needed in advanced mode. Use basic mode to send nothing before consent.',
        docs: DOCS.CONSENT_OVERVIEW,
    },
    'consent/default-too-late': {
        title: 'Consent Mode default set too late',
        fix: 'Move the consent default above the GTM snippet and any gtag config.',
        docs: DOCS.CONSENT,
    },
    'consent/fired-after-accept': { title: 'Tags that fired after accepting' },
    'consent/granted-too-early': { title: 'Consent granted before the choice', fix: 'Default to denied until the visitor chooses.', docs: DOCS.CONSENT },
    'consent/hit-before-default': {
        title: 'Data sent before the consent default',
        fix: 'Set the consent default before any Google tag loads.',
        docs: DOCS.CONSENT,
    },
    'consent/inactive': { title: 'Consent Mode looks inactive', fix: 'Set up Consent Mode through your consent platform.', docs: DOCS.CONSENT },
    'consent/missing-v1': {
        title: 'Consent Mode storage defaults missing',
        fix: 'Set ad_storage and analytics_storage in the default call.',
        docs: DOCS.CONSENT,
    },
    'consent/missing-v2': {
        title: 'Consent Mode v2 signals missing',
        fix: 'Add ad_user_data and ad_personalization to the default and update calls.',
        docs: DOCS.CONSENT,
    },
    'consent/no-default': {
        title: 'No Consent Mode default in the source',
        fix: 'Check that your consent platform sets the default before tags load.',
        docs: DOCS.CONSENT,
    },
    'consent/no-state-before-choice': {
        title: 'No consent state before the choice',
        fix: 'Set the consent default before Google tags load.',
        docs: DOCS.CONSENT,
    },
    'consent/no-update': { title: 'No consent update after accepting', fix: 'Call the consent update when the visitor accepts.', docs: DOCS.CONSENT },
    'consent/nothing-after-accept': { title: 'Nothing fired after accepting' },
    'consent/vendor-before-choice': { title: 'Tag fired before consent', fix: 'Make the tag wait for consent.', docs: DOCS.CONSENT },

    /* privacy */
    'privacy/email': { title: 'Email address in tracking data', fix: 'Remove it, or hash it and use the user_data route.', docs: DOCS.PII },
    'privacy/personal-data': { title: 'Personal data in tracking data', fix: 'Remove it from the dataLayer event.', docs: DOCS.PII },
    'privacy/personal-data-in-url': { title: 'Personal data in the page URL', fix: 'Remove the parameter from the URL before tags fire.', docs: DOCS.PII },
    'privacy/runtime-personal-data': { title: 'Possible personal data', docs: DOCS.PII },
    'privacy/user-data': { title: 'Uses user_data', fix: 'Make sure it is only sent with consent.', docs: DOCS.ENHANCED_CONVERSIONS },

    /* runtime */
    'runtime/capture-failed': { title: 'Browser capture failed', fix: 'Run the scan again. If it keeps failing, use the source results.' },
    'runtime/capture-note': { title: 'Browser capture note' },
    'runtime/tag-not-loaded': { title: 'Tag never loaded', fix: 'Check the tag loads after consent.' },
    'runtime/unexpected-tag': { title: 'Tag loaded by another script', fix: 'Check that you recognise the ID.' },
} satisfies Record<string, Rule>;

export type RuleId = keyof typeof RULE_LIST;

export const RULES: Record<RuleId, Rule> = RULE_LIST;

/* ------------------------------------------------------------------ */
/* Why a problem matters                                               */
/* ------------------------------------------------------------------ */

/** `weight` ranks problems of the same severity in the report's "Fix first" list. */
export const IMPACTS = {
    scan: { weight: 100, text: "The audit couldn't see everything, so other problems may be hidden." },
    indexing: { weight: 95, text: 'The page may not appear in Google search.' },
    consent: { weight: 90, text: "Tracking that doesn't follow the visitor's choice can break privacy law, and limits what Google Ads can use." },
    personalData: { weight: 85, text: "Sending personal data this way breaks Google's terms and may break privacy law." },
    adsBlocked: { weight: 80, text: 'Ads that link to this page can be disapproved or cost more.' },
    conversions: { weight: 75, text: 'Sales from ads can go uncredited or be counted wrongly, so bidding works from bad numbers.' },
    revenue: { weight: 70, text: 'Sales reports will be incomplete or wrong.' },
    searchResult: { weight: 60, text: 'Google may show the wrong address, title or language version in search results.' },
    richResult: { weight: 55, text: 'The page can miss out on extras in search results, such as price, stars or images.' },
    clicks: { weight: 45, text: 'The search result or shared link may be less appealing to click.' },
    reporting: { weight: 40, text: 'Some activity will be missing or mislabelled in your reports.' },
    experience: { weight: 35, text: 'Visitors may find the page slow or awkward to use.' },
    upkeep: { weight: 10, text: 'Tidying this avoids confusion and extra weight on the page.' },
} as const;

export type Impact = keyof typeof IMPACTS;

const DEFAULT_IMPACT: Record<string, Impact> = {
    fetch: 'scan',
    seo: 'searchResult',
    schema: 'richResult',
    tracking: 'upkeep',
    gtm: 'upkeep',
    ga4: 'reporting',
    ads: 'conversions',
    clickid: 'conversions',
    consent: 'consent',
    privacy: 'personalData',
    runtime: 'scan',
};

const IMPACT_OVERRIDES: Partial<Record<RuleId, Impact>> = {
    'ads/adsbot-blocked': 'adsBlocked',
    'fetch/http-error': 'indexing',
    'fetch/redirect': 'experience',
    'ga4/configured-twice': 'revenue',
    'ga4/config-repeated': 'revenue',
    'ga4/currency-format': 'revenue',
    'ga4/currency-missing': 'revenue',
    'ga4/ecommerce-missing': 'revenue',
    'ga4/ecommerce-not-cleared': 'revenue',
    'ga4/ecommerce-top-level': 'revenue',
    'ga4/item-price': 'revenue',
    'ga4/item-quantity': 'revenue',
    'ga4/items-empty': 'revenue',
    'ga4/items-format': 'revenue',
    'ga4/items-missing': 'revenue',
    'ga4/legacy-ecommerce': 'revenue',
    'ga4/not-a-number': 'revenue',
    'ga4/transaction-id-missing': 'revenue',
    'ga4/value-mismatch': 'revenue',
    'ga4/value-missing': 'revenue',
    'gtm/event-without-trigger': 'reporting',
    'gtm/installed-twice': 'revenue',
    'seo/blocked-by-robots': 'indexing',
    'seo/description-missing': 'clicks',
    'seo/description-repeated': 'clicks',
    'seo/googlebot-differs': 'indexing',
    'seo/noindex': 'indexing',
    'seo/noindex-by-javascript': 'indexing',
    'seo/robots-unavailable': 'indexing',
    'seo/social-image-relative': 'clicks',
    'seo/viewport-missing': 'experience',
    'tracking/script-unparsable': 'scan',
};

export const impactOf = (ruleId: RuleId): Impact => IMPACT_OVERRIDES[ruleId] ?? DEFAULT_IMPACT[ruleId.split('/')[0]];
