/**
 * A dashboard's widgets one a page, swiped sideways, with a dot for each and
 * a way to all of them in one column: the Desk of the web UI on a phone.
 */
import { View, signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { Carousel, CarouselContent, CarouselItem } from 'nsh/base';
import { t } from 'nsh/i18n';
import {
  Button,
  Each,
  IconChevronRight,
  PageDots,
  Row,
  Tile,
  TileGrid,
  memo,
} from '@hatch/ui';
import { deskPhone, largeText } from '@hatch/ui/surfaces';
import type { DeskWidget, TilePlace } from '../core/desk';

/** The fewest rows a page is tall, unless `rows` says. */
const MIN_ROWS = 3;

type Entry = { widget: DeskWidget; place: TilePlace };

export function WidgetPages(props: {
  places: () => readonly Entry[];
  /** Before the dots, which are then in the middle. */
  start?: () => JSX.Element;
  /** The fewest rows a page is tall. */
  rows?: () => number;
  /** Shows all in one column. */
  showAll: () => void;
  /** A widget's card, made once. */
  children: (entry: () => Entry) => JSX.Element;
}) {
  const picked = signal(0);
  // As they are read in the column: from the top, then from the left.
  const pages = memo(() =>
    [...props.places()].sort(
      (a, b) => a.place.y - b.place.y || a.place.x - b.place.x,
    ),
  );
  const index = () => Math.min(picked(), Math.max(0, pages().length - 1));
  const label = (page: number) => {
    const widget = pages()[page]?.widget;
    return t('desk.pages.page', {
      index: page + 1,
      total: pages().length,
      name: widget?.name ?? '',
      app: widget?.appName ?? '',
    });
  };
  /** As wide as each other, for the dots to be centered; at a large text
   * size each as wide as its words, on lines of their own. */
  const side = () => (largeText() ? '' : 'flex-1');
  return (
    <Carousel
      index={index()}
      accessibilityLabel={t('desk.pages.title')}
      class={`self-stretch ${deskPhone ? 'gap-5' : 'gap-2'}`}
      onChange={(event) => picked.set(event.index)}
    >
      {/* Out to the screen's edges, past the page's gutter: a card swiped away
          is not cut before them. The phone app's cards cast a shadow: it has
          room above and below too, and the next card's stays out of view. */}
      <CarouselContent
        class={
          deskPhone
            ? '-mx-4 -my-4 px-4 py-4 flex-row gap-8 items-start'
            : '-mx-4 px-4 flex-row gap-4 items-start'
        }
      >
        <Each
          of={pages()}
          key={(entry) => `${entry.widget.id}/${entry.widget.runtime}`}
        >
          {(entry, at) => (
            <CarouselItem
              // The phone app's cards stand in from the gutter, as in 0.1.7.
              class={`w-full shrink-0 ${deskPhone ? 'px-3.5' : ''}`}
              accessibilityLabel={label(at())}
              // WebKit scrolls to what the keyboard reaches without a word
              // to the carousel.
              onFocusIn={() => picked.set(untracked(at))}
            >
              <TileGrid columns={1}>
                <Tile
                  x={0}
                  y={0}
                  w={1}
                  h={Math.max(props.rows?.() ?? MIN_ROWS, entry().place.h)}
                >
                  {props.children(entry)}
                </Tile>
              </TileGrid>
            </CarouselItem>
          )}
        </Each>
      </CarouselContent>
      <Row justify="between" wrap={deskPhone && largeText()}>
        {props.start ? (
          <View class={`min-w-20 items-start ${side()}`}>{props.start()}</View>
        ) : null}
        {/* More dots than fit scroll between the two. */}
        <View class="min-w-0 shrink">
          <PageDots
            count={pages().length}
            index={index()}
            onSelect={(page) => picked.set(page)}
            pageLabel={label}
          />
        </View>
        <View class={props.start ? `min-w-28 items-end ${side()}` : ''}>
          <Button
            kind="subtle"
            size="sm"
            label={t('desk.pages.all')}
            iconEnd={props.start ? IconChevronRight : undefined}
            onPress={props.showAll}
          />
        </View>
      </Row>
    </Carousel>
  );
}
