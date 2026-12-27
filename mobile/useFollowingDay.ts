// Only iOS needs an offline preview for ActivityKit and WidgetKit. Avoid
// shipping the extra calendar engine in the web and Android bundles.
export const useFollowingDay: typeof import('./useFollowingDay.ios').useFollowingDay = () => undefined;
