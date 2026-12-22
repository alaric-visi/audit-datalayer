/**
 * The one list of analytics, advertising and consent vendors. Each entry says how the vendor shows up:
 *
 *  hits     requests that report visitor activity. The capture function answers these itself instead of
 *           sending them. They match host *and* path, so tag libraries on the same hosts still load.
 *  scripts  URLs of the vendor's scripts, for "Tools seen".
 *  code     code inside GTM Custom HTML tags. Defaults to `scripts`, except for Google's own tags.
 *  cookies  first-party cookies the vendor's script sets.
 */

interface HitRule {
    host: RegExp;
    /** Tested against the pathname. Omit when everything on the host is tracking. */
    path?: RegExp;
}

interface Vendor {
    name: string;
    /** Google tags carry Consent Mode state; other vendors are judged by timing alone. */
    google?: true;
    hits?: HitRule;
    scripts?: RegExp;
    code?: RegExp;
    cookies?: RegExp;
}

const domain = (names: string) => new RegExp(`(^|\\.)(${names})$`);

/** Hits are named by the first entry that matches. */
const VENDORS: Vendor[] = [
    /* Google */
    { name: 'Google Tag Manager', google: true, scripts: /googletagmanager\.com\/gtm\.js/ },
    { name: 'Google tag (gtag.js)', google: true, scripts: /googletagmanager\.com\/gtag\/js/ },
    {
        name: 'Google Analytics',
        cookies: /^_(ga|gid|gat)(_|$)/,
        google: true,
        hits: { host: domain('google-analytics\\.com|analytics\\.google\\.com'), path: /\/([grj]\/)?collect$/ },
    },
    {
        name: 'Google Ads / Marketing Platform',
        google: true,
        hits: {
            host: domain('doubleclick\\.net'),
            path: /^\/(activity|[grj]\/collect|ddm\/(activity|track|fls)|td\/|pagead\/((viewthrough)?conversion|1p-|landing|form-data))/,
        },
        scripts: /googleadservices\.com|doubleclick\.net/,
    },
    {
        name: 'Google Ads',
        cookies: /^_(gcl|gac)_/,
        google: true,
        hits: { host: domain('googleadservices\\.com|googlesyndication\\.com'), path: /^\/(ccm\/|pagead\/((viewthrough)?conversion|1p-|landing|form-data))/ },
        code: /googleadservices\.com|gtag\(\s*['"]config['"]\s*,\s*['"]AW-/,
    },
    {
        name: 'Google tag',
        google: true,
        hits: {
            host: /^(www|adservice)\.google\.(com?\.)?[a-z]{2,3}$/,
            path: /^\/(pagead\/|ads\/ga-audiences|ccm\/(collect|form-data)|rmkt\/collect|measurement\/conversion|ddm\/fls|gmp\/conversion)/,
        },
    },
    { name: 'Google Merchant Center', google: true, hits: { host: domain('merchant-center-analytics\\.goog') } },

    /* Advertising */
    {
        name: 'Meta Pixel',
        cookies: /^_fb[pc]$/,
        hits: { host: domain('facebook\\.com'), path: /^\/tr(\/|$)/ },
        scripts: /connect\.facebook\.net/,
        code: /fbq\(|connect\.facebook\.net/,
    },
    {
        name: 'TikTok Pixel',
        cookies: /^(_ttp$|_tt_|ttcsid)/,
        hits: { host: domain('tiktok\\.com|tiktokw\\.us'), path: /^\/api\// },
        scripts: /analytics\.tiktok\.com/,
        code: /analytics\.tiktok\.com|ttq\.(load|track|page)/,
    },
    {
        name: 'LinkedIn Insight',
        cookies: /^(li_|ln_or$)/,
        hits: { host: /^px\d*\.ads\.linkedin\.com$/ },
        scripts: /snap\.licdn\.com/,
        code: /_linkedin_partner_id|snap\.licdn\.com/,
    },
    {
        name: 'Microsoft UET',
        cookies: /^_uet/,
        hits: { host: /^bat\.bing\.(com|net)$/, path: /^\/action/ },
        scripts: /bat\.bing\.(com|net)/,
        code: /bat\.bing\.(com|net)|uetq/,
    },
    {
        name: 'Pinterest Tag',
        cookies: /^(_pin_|_derived_epik|_epik)/,
        hits: { host: /^ct\.pinterest\.com$/ },
        scripts: /s\.pinimg\.com/,
        code: /pintrk\(|s\.pinimg\.com\/ct/,
    },
    { name: 'Snap Pixel', cookies: /^_(scid|sctr)/, hits: { host: /^tr[\w-]*\.snapchat\.com$/ }, scripts: /sc-static\.net/, code: /snaptr\(|sc-static\.net/ },
    { name: 'Reddit Pixel', cookies: /^_rdt_/, hits: { host: /^alb\.reddit\.com$/ }, scripts: /redditstatic\.com\/ads/, code: /rdt\(|redditstatic\.com\/ads/ },
    {
        name: 'X (Twitter) Pixel',
        cookies: /^_twclid$/,
        hits: { host: domain('analytics\\.twitter\\.com|analytics\\.x\\.com|t\\.co'), path: /\/i\/adsct/ },
        scripts: /static\.ads-twitter\.com/,
        code: /twq\(|static\.ads-twitter\.com/,
    },
    { name: 'Taboola', cookies: /^(t_gid|t_pt_gid)$/, hits: { host: /^trc[\w-]*\.taboola\.com$/ }, scripts: /cdn\.taboola\.com/ },
    { name: 'Outbrain', hits: { host: /^tr\.outbrain\.com$/ }, scripts: /amplify\.outbrain\.com/ },
    { name: 'Quora Pixel', hits: { host: /^q\.quora\.com$/ }, scripts: /a\.quora\.com\/qevents/ },
    {
        name: 'Criteo',
        cookies: /^cto_/,
        hits: { host: /^(sslwidget|widget|gum)\.criteo\.com$/, path: /^\/event/ },
        scripts: /criteo\.(com|net)/,
        code: /criteo/i,
    },
    { name: 'Amazon Ads', hits: { host: /^s\.amazon-adsystem\.com$/ } },

    /* Analytics and marketing tools */
    { name: 'Microsoft Clarity', cookies: /^_cl(ck|sk)$/, hits: { host: domain('clarity\\.ms'), path: /\/collect/ }, scripts: /clarity\.ms/ },
    {
        name: 'Hotjar',
        cookies: /^_hj/,
        hits: { host: domain('in\\.hotjar\\.com|metrics\\.hotjar\\.io|content\\.hotjar\\.io') },
        scripts: /hotjar\.(com|io)/,
        code: /hotjar/i,
    },
    { name: 'HubSpot', cookies: /^(__hs|hubspotutk$)/, hits: { host: /^track[\w-]*\.hubspot\.com$/ }, scripts: /js\.hs-scripts\.com|js\.hs-analytics\.net/ },
    {
        name: 'Segment',
        cookies: /^ajs_/,
        hits: { host: domain('api\\.segment\\.io|segmentapis\\.com'), path: /^\/v1\/(t|p|i|g|a|s|m|b|track|page|identify|group|alias|screen|batch)$/ },
        scripts: /cdn\.segment\.com/,
    },
    {
        name: 'Klaviyo',
        cookies: /^__kla_id$/,
        hits: { host: /^(a|telemetric)\.klaviyo\.com$/, path: /event|track|identify|profiles/i },
        scripts: /static\.klaviyo\.com/,
    },
    { name: 'Mixpanel', cookies: /^mp_/, hits: { host: domain('mixpanel\\.com'), path: /^\/(track|engage|groups|record)/ }, scripts: /cdn\.mxpnl\.com/ },
    {
        name: 'Amplitude',
        cookies: /^(amplitude_id|AMP_)/,
        hits: { host: domain('amplitude\\.com'), path: /^\/(2\/httpapi|batch|httpapi)?$/ },
        scripts: /cdn\.amplitude\.com/,
    },
    { name: 'Heap', cookies: /^_hp2_/, hits: { host: domain('heapanalytics\\.com'), path: /^\/(h|api\/)/ }, scripts: /cdn\.heapanalytics\.com/ },
    { name: 'Adobe Experience Platform', hits: { host: domain('adobedc\\.net|demdex\\.net'), path: /^\/ee\// } },
    { name: 'Adobe Experience Platform Tags', scripts: /assets\.adobedtm\.com/ },
    { name: 'Adobe Analytics', cookies: /^(AMCV_|s_vi$|s_sq$)/, hits: { host: /./, path: /^\/b\/ss\// } },
    { name: 'Tealium', scripts: /tags\.tiqcdn\.com/ },
    { name: 'Matomo', cookies: /^_pk_/, hits: { host: /./, path: /\/(matomo|piwik)\.php$/ }, scripts: /matomo/ },
    { name: 'Intercom', scripts: /widget\.intercom\.io/ },
];

const CONSENT_PLATFORMS: Array<{ name: string; scripts: RegExp }> = [
    { name: 'OneTrust', scripts: /cookielaw\.org|onetrust\.com/ },
    { name: 'Cookiebot', scripts: /cookiebot\.com/ },
    { name: 'Didomi', scripts: /privacy-center\.org/ },
    { name: 'Usercentrics', scripts: /usercentrics\.eu/ },
    { name: 'Quantcast Choice', scripts: /quantcast\.com\/choice|cmp\.quantcast\.com/ },
    { name: 'TrustArc', scripts: /trustarc\.com/ },
    { name: 'CookieYes', scripts: /cookieyes\.com/ },
    { name: 'iubenda', scripts: /iubenda\.com/ },
    { name: 'Osano', scripts: /osano\.com/ },
    { name: 'Termly', scripts: /termly\.io/ },
    { name: 'Axeptio', scripts: /axept\.io/ },
    { name: 'consentmanager', scripts: /consentmanager\.net/ },
    { name: 'Sourcepoint', scripts: /sourcepoint|privacy-mgmt\.com/ },
    { name: 'Complianz', scripts: /complianz/ },
];

/* ------------------------------------------------------------------ */
/* Requests                                                            */
/* ------------------------------------------------------------------ */

/** GA4 hits, including server-side tagging on any host and path. */
export function isGa4Request(url: URL): boolean {
    if (/\/g\/collect$/.test(url.pathname)) return true;
    const p = url.searchParams;
    return p.get('v') === '2' && /^G-[A-Z0-9]+$/.test(p.get('tid') ?? '') && (p.has('en') || p.has('cid') || p.has('gtm'));
}

/** The vendor a tracking request reports to, or undefined when the URL isn't one. */
export function trackingVendor(rawUrl: string): { name: string; google: boolean } | undefined {
    let url: URL;
    try {
        url = new URL(rawUrl);
    } catch {
        return undefined;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    // Tag libraries (conversion_async.js, gpt.js, ...) must load, or the tags that need them never run.
    if (/\.m?js$/.test(url.pathname)) return undefined;
    const vendor = VENDORS.find(({ hits }) => hits && hits.host.test(url.hostname) && (!hits.path || hits.path.test(url.pathname)));
    if (vendor) return { name: vendor.name, google: vendor.google === true };
    return isGa4Request(url) ? { name: 'Google Analytics', google: true } : undefined;
}

/* ------------------------------------------------------------------ */
/* Scripts and code                                                    */
/* ------------------------------------------------------------------ */

const namesSeen = (urls: string[], table: Array<{ name: string; scripts?: RegExp }>) => [
    ...new Set(urls.flatMap((url) => table.filter(({ scripts }) => scripts?.test(url)).map(({ name }) => name))),
];

export const vendorsLoaded = (urls: string[]): string[] => namesSeen(urls, VENDORS);
export const consentPlatformsLoaded = (urls: string[]): string[] => namesSeen(urls, CONSENT_PLATFORMS);

/** Vendors whose code appears in a snippet of HTML or JavaScript, such as a GTM Custom HTML tag. */
export const vendorsInCode = (code: string): string[] => VENDORS.filter((v) => (v.code ?? (v.google ? undefined : v.scripts))?.test(code)).map((v) => v.name);

/** The tracking vendor that sets this cookie, or undefined for cookies the audit doesn't recognise. */
export const cookieVendor = (name: string): string | undefined => VENDORS.find((v) => v.cookies?.test(name))?.name;
