type TTabsTitle = {
    [key: string]: string | number;
};

type TDashboardTabIndex = {
    [key: string]: number;
};

export const tabs_title: TTabsTitle = Object.freeze({
    WORKSPACE: 'Workspace',
    CHART: 'Chart',
});

export const DBOT_TABS: TDashboardTabIndex = Object.freeze({
    DASHBOARD: 0,
    BOT_BUILDER: 1,
    FREE_BOTS: 2,
    TRADING_CENTER: 3,
    MATCHES_TOOL: 4,
    MANUAL_TRADER: 5,
    BULK_TRADER: 6,
    CHART: 7,
    STRATEGY_LAB: 8,
    TUTORIAL: 9,
});

export const MAX_STRATEGIES = 10;

export const TAB_IDS = ['id-dbot-dashboard', 'id-bot-builder', 'id-free-bots', 'id-trading-center', 'id-matches-tool', 'id-manual-trader', 'id-bulk-trader', 'id-charts', 'id-strategy-lab', 'id-tutorials'];

export const DEBOUNCE_INTERVAL_TIME = 500;
