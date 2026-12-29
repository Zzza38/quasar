Pod::Spec.new do |s|
  s.name = 'QuasarLive'
  s.version = '1.0.0'
  s.summary = 'Quasar class countdown'
  s.author = 'Quasar'
  s.homepage = 'https://getquasarapp.com'
  s.license = 'Proprietary'
  s.source = { git: 'https://github.com/Zzza38/quasar.git' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
