module.exports = {
  presets: ['module:@react-native/babel-preset'],
  plugins: [
    [
      'module-resolver',
      {
        root: ['.'],
        alias: {
          '@': './src',
        },
      },
    ],
    // react-native-reanimated/plugin 必须位于 plugins 数组最后
    'react-native-reanimated/plugin',
  ],
};
