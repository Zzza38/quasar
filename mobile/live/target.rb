# CocoaPods ships xcodeproj. Keep the generated Expo project disposable.
project = Xcodeproj::Project.open(File.expand_path('../ios/QuasarPreview.xcodeproj', __dir__))
unless project.targets.any? { |target| target.name == 'QuasarActivity' }
  app = project.targets.find { |target| target.name == 'QuasarPreview' }
  widget = project.new_target(:app_extension, 'QuasarActivity', :ios, '16.4')
  group = project.new_group('QuasarActivity', '../live')
  widget.add_file_references([
    group.new_file('QuasarActivity.swift'),
    group.new_file('../modules/quasar-live/apple/PeriodAttributes.swift')
  ])
  widget.build_configurations.each do |config|
    config.build_settings.merge!(
      'PRODUCT_NAME' => 'QuasarActivity',
      'PRODUCT_BUNDLE_IDENTIFIER' => 'com.getquasarapp.preview.activity',
      'INFOPLIST_FILE' => '../live/Info.plist',
      'SWIFT_VERSION' => '5.0',
      'APPLICATION_EXTENSION_API_ONLY' => 'YES',
      'TARGETED_DEVICE_FAMILY' => '1',
      'SKIP_INSTALL' => 'YES'
    )
  end
  app.add_dependency(widget)
  embed = app.new_copy_files_build_phase('Embed App Extensions')
  embed.dst_subfolder_spec = '13'
  embed.add_file_reference(widget.product_reference).settings = { 'ATTRIBUTES' => ['RemoveHeadersOnCopy'] }
  app.build_phases.move(embed, app.build_phases.index(app.resources_build_phase) + 1)
  project.save
end
