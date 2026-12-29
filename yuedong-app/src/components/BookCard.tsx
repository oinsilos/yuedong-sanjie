/**
 * BookCard —— 书斋横卡，还原 .book-card：固定宽 104，封面 3:4.1 / 圆角 12，
 * 标题最多 2 行，作者单行省略。
 */
import React from 'react';
import {View, Text, Pressable, StyleSheet} from 'react-native';
import type {StyleProp, ViewStyle} from 'react-native';
import {colors, fontSize} from '@/theme';
import type {BookItem} from '@/types';
import {Cover} from './Cover';

export interface BookCardProps {
  book: BookItem;
  onPress?: (book: BookItem) => void;
  style?: StyleProp<ViewStyle>;
}

export const BOOK_CARD_WIDTH = 104;

export function BookCard({
  book,
  onPress,
  style,
}: BookCardProps): React.ReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onPress?.(book)}
      style={({pressed}) => [styles.card, style, pressed && styles.pressed]}
    >
      <View style={styles.coverWrap}>
        <Cover
          title={book.title}
          seed={book.title}
          kind="BOOK"
          width="100%"
          height="100%"
          radius={12}
        />
      </View>
      <Text style={styles.title} numberOfLines={2}>
        {book.title}
      </Text>
      {book.author ? (
        <Text style={styles.author} numberOfLines={1}>
          {book.author}
        </Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    width: BOOK_CARD_WIDTH,
    flex: 0,
  },
  pressed: {
    opacity: 0.92,
  },
  coverWrap: {
    width: '100%',
    aspectRatio: 3 / 4.1,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface2,
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 9,
    shadowOffset: {width: 0, height: 8},
    elevation: 5,
  },
  title: {
    marginTop: 8,
    fontSize: fontSize.f12,
    fontWeight: '700',
    lineHeight: 17,
    color: colors.ink,
  },
  author: {
    marginTop: 3,
    fontSize: fontSize.f10,
    color: colors.muted,
  },
});

export default BookCard;
