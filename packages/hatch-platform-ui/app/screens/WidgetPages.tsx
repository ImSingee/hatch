/**
 * A dashboard's widgets one a page, swiped sideways, with a dot for each and
 * a way to all of them in one column: the Desk of the web UI on a phone.
 */
import { signal, untracked } from 'nsh';
import type { JSX } from 'nsh';
import { Carousel, CarouselContent, CarouselItem } from 'nsh/base';
import { t } from 'nsh/i18n';
import { Button, Each, PageDots, Row, Tile, TileGrid } from '@hatch/ui';
import type { DeskWidget, TilePlace } from '../core/desk';

/** The fewest rows a page is tall. */
const MIN_ROWS = 3;

type Entry = { widget: DeskWidget; place: TilePlace };

export function WidgetPages(props: {
  places: () => readonly Entry[];
  /** Shows all in one column. */
  showAll: () => void;
  /** A widget's card, made once. */
  children: (entry: () => Entry) => JSX.Element;
}) {
  const picked = signal(0);
  const index = () =>
    Math.min(picked(), Math.max(0, props.places().length - 1));
  const label = (page: number) => {
    const widget = props.places()[page]?.widget;
    return t('desk.pages.page', {
      index: page + 1,
      total: props.places().length,
      name: widget?.name ?? '',
      app: widget?.appName ?? '',
    });
  };
  return (
    <Carousel
      index={index()}
      accessibilityLabel={t('desk.pages.title')}
      class="self-stretch gap-2"
      onChange={(event) => picked.set(event.index)}
    >
      <CarouselContent class="self-stretch flex-row gap-4 items-start">
        <Each
          of={props.places()}
          key={(entry) => `${entry.widget.id}/${entry.widget.runtime}`}
        >
          {(entry, at) => (
            <CarouselItem
              class="w-full shrink-0"
              accessibilityLabel={label(at())}
              // WebKit scrolls to what the keyboard reaches without a word
              // to the carousel.
              onFocusIn={() => picked.set(untracked(at))}
            >
              <TileGrid columns={1}>
                <Tile x={0} y={0} w={1} h={Math.max(MIN_ROWS, entry().place.h)}>
                  {props.children(entry)}
                </Tile>
              </TileGrid>
            </CarouselItem>
          )}
        </Each>
      </CarouselContent>
      <Row justify="between">
        <PageDots
          count={props.places().length}
          index={index()}
          onSelect={(page) => picked.set(page)}
          pageLabel={label}
        />
        <Button
          kind="subtle"
          size="sm"
          label={t('desk.pages.all')}
          onPress={props.showAll}
        />
      </Row>
    </Carousel>
  );
}
