/**
 * Tag —— 小角标。默认深色玻璃（压在封面/Hero 上，对应 .poster-cover .tag）；
 * variant 提供 brand / film / book / live / music 实色或淡底语义。
 */
import React from 'react';
import {View, Text, StyleSheet} from 'react-native';
import type {StyleProp, ViewStyle, TextStyle} from 'react-native';
import {colors, radius, fontSize} from '@/theme';

export type TagVariant =
  | 'media' // 封面深玻璃（默认）
  | 'brand'
  | 'film'
  | 'book'
  | 'live'
  | 'music'
  | 'brandSoft'
  | 'filmSoft'
  | 'bookSoft'
  | 'liveSoft'
  | 'musicSoft';

export interface TagProps {
  label: string;
  variant?: TagVariant;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
}

const VARIANT_STYLE: Record<TagVariant, {box: ViewStyle; text: TextStyle}> = {
  media: {
    box: {
      backgroundColor: 'rgba(8,10,8,0.92)',
      borderColor: 'rgba(255,255,255,0.16)',
    },
    text: {color: '#FFFFFF'},
  },
  brand: {
    box: {backgroundColor: colors.brand, borderColor: colors.brand},
    text: {color: colors.brandInk},
  },
  film: {
    box: {backgroundColor: colors.film, borderColor: colors.film},
    text: {color: colors.filmInk},
  },
  book: {
    box: {backgroundColor: colors.book, borderColor: colors.book},
    text: {color: colors.bookInk},
  },
  live: {
    box: {backgroundColor: colors.live, borderColor: colors.live},
    text: {color: colors.liveInk},
  },
  music: {
    box: {backgroundColor: colors.music, borderColor: colors.music},
    text: {color: colors.musicInk},
  },
  brandSoft: {
    box: {backgroundColor: colors.brandSoft, borderColor: 'transparent'},
    text: {color: colors.brandDeep},
  },
  filmSoft: {
    box: {backgroundColor: colors.filmSoft, borderColor: 'transparent'},
    text: {color: colors.film},
  },
  bookSoft: {
    box: {backgroundColor: colors.bookSoft, borderColor: 'transparent'},
    text: {color: colors.book},
  },
  liveSoft: {
    box: {backgroundColor: colors.liveSoft, borderColor: 'transparent'},
    text: {color: colors.live},
  },
  musicSoft: {
    box: {backgroundColor: colors.musicSoft, borderColor: 'transparent'},
    text: {color: colors.music},
  },
};

export function Tag({
  label,
  variant = 'media',
  style,
  textStyle,
}: TagProps): React.ReactElement {
  const v = VARIANT_STYLE[variant];
  return (
    <View style={[styles.tag, v.box, style]}>
      <Text numberOfLines={1} style={[styles.text, v.text, textStyle]}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tag: {
    height: 20,
    paddingHorizontal: 7,
    borderRadius: radius.pill,
    borderWidth: 1,
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: {
    fontSize: fontSize.f10,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
});

export default Tag;
