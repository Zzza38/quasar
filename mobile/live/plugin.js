const { withPodfile, withInfoPlist } = require('expo/config-plugins');

module.exports = config => {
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
