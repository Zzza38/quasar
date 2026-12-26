require 'fileutils'
require 'json'

# A watch companion needs separate provisioning. Include it for paired builds
# only, so a SideStore user can keep the phone widget with two App IDs.
def add_watch(project, app)
  watch = project.targets.find { |target| target.name == 'QuasarWatch' }
  unless watch
    watch = project.new_target(:application, 'QuasarWatch', :watchos, '11.0')
    app.add_dependency(watch)
    embed = app.new_copy_files_build_phase('Embed Watch Content')
    embed.dst_subfolder_spec = '16'
    embed.dst_path = '$(CONTENTS_FOLDER_PATH)/Watch'
    embed.add_file_reference(watch.product_reference).settings = { 'ATTRIBUTES' => ['RemoveHeadersOnCopy'] }
    app.build_phases.move(embed, app.build_phases.index(app.resources_build_phase) + 1)
  end
  group = project.main_group['QuasarWatch'] || project.new_group('QuasarWatch', '../watch')
  files = %w[QuasarWatch.swift ../live/Countdown.swift] +
          %w[BellSchedule ScheduleStore].map { |name| "../modules/quasar-live/apple/#{name}.swift" }
  files.each do |path|
    ref = group.files.find { |f| f.path == path } || group.new_file(path)
    watch.source_build_phase.add_file_reference(ref, true)
  end

  catalog = '../ios/QuasarWatch/Assets.xcassets'
  root = File.expand_path(catalog, __dir__)
  icon = File.join(root, 'AppIcon.appiconset')
  FileUtils.mkdir_p(icon)
  info = { 'version' => 1, 'author' => 'xcode' }
  File.write(File.join(root, 'Contents.json'), JSON.generate({ 'info' => info }))
  source = Dir[File.expand_path('../ios/QuasarPreview/Images.xcassets/AppIcon.appiconset/*1024*.png', __dir__)].first
  FileUtils.cp(source, File.join(icon, 'Icon.png'))
  images = [{ 'filename' => 'Icon.png', 'idiom' => 'universal', 'platform' => 'watchos', 'size' => '1024x1024' }]
  File.write(File.join(icon, 'Contents.json'), JSON.generate({ 'info' => info, 'images' => images }))
  ref = group.files.find { |f| f.path == catalog } || group.new_file(catalog)
  watch.resources_build_phase.add_file_reference(ref, true)

  watch.build_configurations.each do |config|
    config.build_settings.merge!(
      'PRODUCT_NAME' => 'QuasarWatch',
      'PRODUCT_BUNDLE_IDENTIFIER' => 'com.getquasarapp.preview.watchkitapp',
      'INFOPLIST_FILE' => '../watch/Info.plist',
      'ASSETCATALOG_COMPILER_APPICON_NAME' => 'AppIcon',
      'SWIFT_VERSION' => '5.0',
      'SDKROOT' => 'watchos',
      'TARGETED_DEVICE_FAMILY' => '4',
      'WATCHOS_DEPLOYMENT_TARGET' => '11.0',
      'SKIP_INSTALL' => 'YES'
    )
  end
end
