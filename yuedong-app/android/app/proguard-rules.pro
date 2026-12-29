# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Add any project specific keep options here:

# App classes
-keep class com.yuedongapp.** { *; }

# React Native bridge / native modules
-keep class org.reactnative.** { *; }
-keep class com.facebook.react.** { *; }
-keep class com.facebook.hermes.** { *; }
-keep class com.facebook.jni.** { *; }

# react-native-fs
-keep class com.rnfs.** { *; }

# react-native-video
-keep class com.brentvatne.** { *; }

# react-native-mmkv
-keep class com.tencent.mmkv.** { *; }

# react-native-reanimated / gesture-handler / screens / svg
-keep class com.swmansion.** { *; }
-keep class com.horcrux.** { *; }

# community modules / async-storage / safe-area / screens
-keep class com.reactnativecommunity.** { *; }
-keep class com.oblador.** { *; }
-keep class com.th3rdwave.** { *; }
-keep class net.butterflytv.** { *; }

# Keep annotations and generic signatures used by reflection
-keepattributes *Annotation*, Signature, InnerClasses, EnclosingMethod

-dontwarn javax.annotation.**
-dontwarn okhttp3.**
-dontwarn okio.**
