const { withPodfile, withInfoPlist, withEntitlementsPlist } = require('expo/config-plugins');

module.exports = config => {
  withEntitlementsPlist(config, config => {
    config.modResults['com.apple.security.application-groups'] = ['group.com.getquasarapp.preview.schedule'];
    return config;
  });
  withInfoPlist(config, config => {
    config.modResults.NSSupportsLiveActivities = true;
    return config;
  });
  return withPodfile(config, config => {
    const line = "require_relative '../live/target'";
    if (!config.modResults.contents.includes(line)) config.modResults.contents += '\n' + line + '\n';
    return config;
  });
};
