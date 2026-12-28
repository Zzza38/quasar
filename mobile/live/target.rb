# CocoaPods ships xcodeproj. Keep the generated Expo project disposable.
project = Xcodeproj::Project.open(File.expand_path('../ios/QuasarPreview.xcodeproj', __dir__))
app = project.targets.find { |target| target.name == 'QuasarPreview' }
widget = project.targets.find { |target| target.name == 'QuasarActivity' }
unless widget
  widget = project.new_target(:app_extension, 'QuasarActivity', :ios, '16.4')
  app.add_dependency(widget)
  embed = app.new_copy_files_build_phase('Embed App Extensions')
  embed.dst_subfolder_spec = '13'
  embed.add_file_reference(widget.product_reference).settings = { 'ATTRIBUTES' => ['RemoveHeadersOnCopy'] }
  app.build_phases.move(embed, app.build_phases.index(app.resources_build_phase) + 1)
end

group = project.main_group['QuasarActivity'] || project.new_group('QuasarActivity', '../live')
# Also retire the old App Intent in an existing Expo prebuild.
group.files.select { |file| file.path == 'RefreshPeriod.swift' }.each do |file|
  widget.source_build_phase.remove_file_reference(file)
  app.source_build_phase.remove_file_reference(file)
  file.remove_from_project
end
# Shortcuts runs this action in the phone app, including while locked.
intent = group.files.find { |file| file.path == 'DismissFinishedDay.swift' } || group.new_file('DismissFinishedDay.swift')
app.source_build_phase.add_file_reference(intent, true)
files = %w[QuasarActivity.swift Countdown.swift ScheduleWidget.swift] +
        %w[PeriodAttributes BellSchedule ScheduleStore].map { |name| "../modules/quasar-live/apple/#{name}.swift" }
files.each do |path|
  ref = group.files.find { |f| f.path == path } || group.new_file(path)
  widget.source_build_phase.add_file_reference(ref, true)
end
# The extension renders independently of the fonts registered by Expo.
font = '../node_modules/@expo-google-fonts/manrope/800ExtraBold/Manrope_800ExtraBold.ttf'
ref = group.files.find { |file| file.path == font } || group.new_file(font)
widget.resources_build_phase.add_file_reference(ref, true)
widget.build_configurations.each do |config|
  config.build_settings.merge!(
    'PRODUCT_NAME' => 'QuasarActivity',
    'PRODUCT_BUNDLE_IDENTIFIER' => 'com.getquasarapp.preview.activity',
    'INFOPLIST_FILE' => '../live/Info.plist',
    'SWIFT_VERSION' => '5.0',
    'CODE_SIGN_ENTITLEMENTS' => '../live/Schedule.entitlements',
    'APPLICATION_EXTENSION_API_ONLY' => 'YES',
    'TARGETED_DEVICE_FAMILY' => '1',
    'SKIP_INSTALL' => 'YES'
  )
end
if ENV['QUASAR_WATCH'] == '1'
  require_relative '../watch/target'
  add_watch(project, app)
end
project.save
