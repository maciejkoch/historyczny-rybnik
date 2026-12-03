import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  Injector,
  signal,
  viewChild,
} from '@angular/core';
import { DecimalPipe, NgTemplateOutlet } from '@angular/common';
import { Marked } from 'marked';
import type { z } from 'zod';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { PanelLayout } from '../../atlas/panel-layout';
import { PortalHeader } from '../../layout/portal-header/portal-header';
import { Creator, CreatorDraft as Draft } from '../creator';
import { CreatorSources } from './creator-sources';
import { DraftForm } from './draft-form';
import { ConfirmDialog } from '../../shared/confirm-dialog/confirm-dialog';
import { Account } from '../../places/account';
import { PlaceDetailsPanel } from '../../atlas/place-details-panel';
import { draftPreview } from './draft-preview';
import { PublicPlaces } from '../../places/public-places';
import type { Place } from '../../places/place';
import { validatePublication } from '../../../../functions/src/contracts/publication.mjs';
import {
  AI_MESSAGE_LIMIT,
  WEB_SEARCH_QUERY_RATE_USD,
  type aiChatHistorySchema,
  type aiSourceEventSchema,
} from '../../../../functions/src/contracts/creator-ai.mjs';

type ChatHistory = z.infer<typeof aiChatHistorySchema>;
type SourceEvent = z.infer<typeof aiSourceEventSchema>;

const SEPARATOR_WIDTH = 8;
const PLN_PER_USD = 4;

type ChatUserMessage = { role: 'user'; text: string; incomplete?: boolean };
type ChatModelStream = { role: 'model'; text: string; streaming: true };

type ChatMessage =
  | ChatUserMessage
  | {
      role: 'model';
      streaming?: false;
      html: string;
      totalCostUsd: number;
      costComplete: boolean;
      saved: boolean;
      sources: SourceEvent[];
    };

function escapeChatText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const chatMarkdown = new Marked({
  breaks: true,
  renderer: {
    html: ({ text }) => escapeChatText(text),
    image: ({ text }) => escapeChatText(text),
  },
});

function renderChatMarkdown(text: string): string {
  try {
    return chatMarkdown.parse(text, { async: false });
  } catch {
    return escapeChatText(text).replaceAll('\n', '<br>');
  }
}
@Component({
  selector: 'app-creator-draft',
  host: { class: 'flex h-dvh flex-col' },
  imports: [
    RouterLink,
    PanelLayout,
    PortalHeader,
    DraftForm,
    CreatorSources,
    ConfirmDialog,
    PlaceDetailsPanel,
    DecimalPipe,
    NgTemplateOutlet,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    .creator-separator {
      display: grid;
      place-items: center;
      width: 8px;
      flex: none;
      cursor: col-resize;
      touch-action: none;
      background: var(--color-base-200);
      border-inline: 1px solid var(--color-line);
    }
    .creator-separator span {
      width: 2px;
      height: 2.5rem;
      border-radius: 2px;
      background: var(--color-muted);
    }
    .creator-separator:hover,
    .creator-separator:focus-visible {
      background: var(--color-line);
    }
    .creator-separator:focus-visible {
      outline: 1px solid var(--color-primary);
      outline-offset: -1px;
    }
    @media (width < 1100px) {
      .creator-separator {
        display: none;
      }
      .creator-panel:not(.panel-collapsed) {
        height: 70dvh;
      }
    }
    @media (width >= 1100px) {
      .creator-panel-fill {
        flex-grow: 1;
      }
      .creator-panel-center {
        flex: 1;
        min-width: 280px;
      }
    }
  `,
  template: ` <header appPortalHeader></header>
    <main class="flex w-full min-h-0 flex-1 flex-col px-5 py-6">
      <div class="flex flex-wrap items-center gap-x-6 gap-y-2">
        <a routerLink="/kreator" class="link">← Lista miejsc</a>
        <h1 class="text-2xl font-semibold">{{ draft()?.data?.name || 'Nowy szkic' }}</h1>
        <span role="status" class="text-sm">{{ statusText() }}</span>
        <div class="ml-auto flex items-center gap-2">
          @if (draft(); as currentDraft) {
            <a
              routerLink="/kreator/zrodla"
              [queryParams]="{ szkic: currentDraft.id }"
              class="btn btn-outline"
              >Źródła</a
            >
          }
          @if (draft() && placeStatus() === 'published' && saveState() === 'saved') {
            <span class="badge badge-success" role="status">Opublikowane</span>
          } @else {
            <button
              type="button"
              class="btn btn-primary"
              [disabled]="
                !draft() || busy() || saveState() !== 'saved' || placeStatus() === 'unknown'
              "
              (click)="requestPublish()"
            >
              {{ published() ? 'Publikuj zmiany' : 'Publikuj' }}
            </button>
          }
          @if (draft() && placeStatus() === 'unknown' && saveState() === 'saved') {
            <span role="alert" class="text-sm text-error-content"
              >Nie udało się sprawdzić stanu publikacji.</span
            >
            <button type="button" class="btn btn-sm" (click)="refreshPlaceStatus()">
              Sprawdź stan publikacji
            </button>
          }
          <details #actionsMenu class="dropdown dropdown-end">
            <summary class="btn btn-outline" [class.btn-disabled]="busy()">Więcej</summary>
            <ul class="menu dropdown-content z-20 w-72 rounded-box bg-base-100 p-2 shadow">
              @if (published()) {
                <li>
                  <button
                    type="button"
                    [disabled]="busy()"
                    (click)="actionsMenu.open = false; requestAction('restore')"
                  >
                    Przywróć szkic do wersji opublikowanej
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    [disabled]="busy()"
                    (click)="actionsMenu.open = false; requestAction('unpublish')"
                  >
                    Wycofaj z publikacji
                  </button>
                </li>
              } @else if (draft() && placeStatus() === 'draft') {
                <li>
                  <button
                    type="button"
                    [disabled]="busy() || !!form()?.uploading() || !!sourcePanel()?.working()"
                    (click)="actionsMenu.open = false; requestAction('delete')"
                  >
                    Usuń szkic
                  </button>
                </li>
              }
            </ul>
          </details>
        </div>
        @if (saveState() === 'error') {
          <button class="btn btn-sm" (click)="retry()">Ponów zapis</button>
        }
      </div>
      <app-confirm-dialog
        #actionDialog
        [title]="actionTitle()"
        [message]="actionMessage()"
        [confirmLabel]="action() === 'restore' ? 'Przywróć szkic' : actionTitle()"
        [destructive]="action() !== 'publish'"
        (closed)="confirmAction($event)"
      />
      <app-confirm-dialog
        #clearChatDialog
        title="Wyczyść czat"
        message="Twoja rozmowa z AI dla tego szkicu zostanie usunięta. Zapisane zmiany szkicu i źródła pozostaną dostępne."
        confirmLabel="Wyczyść czat"
        [destructive]="true"
        (closed)="$event && clearChat()"
      />
      @if (operationMessage()) {
        <p role="alert" class="alert alert-error mt-3">{{ operationMessage() }}</p>
      }
      @if (issues().length) {
        <div role="alert" class="alert alert-error mt-3 block">
          <p>Nie można opublikować. Popraw wskazane pola:</p>
          <ul>
            @for (issue of issues(); track $index) {
              <li>
                <button type="button" class="link" (click)="focusIssue(issue.path)">
                  {{ issue.message }}
                </button>
              </li>
            }
          </ul>
        </div>
      }
      <app-confirm-dialog
        title="Niezapisane zmiany"
        message="Zmiany nie zostały zapisane. Czy chcesz opuścić edytor?"
        confirmLabel="Opuść"
        cancelLabel="Zostań"
        [destructive]="true"
        (closed)="confirmLeave($event)"
      />
      @if (error()) {
        <p role="alert" class="alert alert-error mt-5">
          Nie udało się otworzyć szkicu. <button class="btn btn-sm" (click)="load()">Ponów</button>
        </p>
      } @else if (!draft()) {
        <p class="mt-5" role="status">Wczytywanie szkicu…</p>
      } @else {
        <p id="creator-resize-help" class="sr-only">
          Przeciągnij krawędź panelu. Strzałki lewo i prawo przesuwają krawędź; Shift przyspiesza
          zmianę, Home ustawia minimum, a End maksimum dostępne w bieżącym układzie.
        </p>
        <ng-template #panelHeader let-id="id" let-title="title" let-layout="layout">
          <div
            class="flex shrink-0 items-center gap-1 bg-base-100 py-2"
            [class.justify-center]="layout.isCollapsed()"
            [class.border-b]="!layout.isCollapsed()"
            [class.border-base-300]="!layout.isCollapsed()"
            [class.px-4]="!layout.isCollapsed() && id !== 'creator-preview'"
            [class.px-2]="!layout.isCollapsed() && id === 'creator-preview'"
          >
            <h2
              class="min-w-0 truncate text-xl font-semibold"
              [class.sr-only]="layout.isCollapsed()"
            >
              {{ title }}
            </h2>
            <div class="flex shrink-0 items-center gap-1" [class.ml-auto]="!layout.isCollapsed()">
              @if (id === 'creator-ai' && !layout.isCollapsed()) {
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  [disabled]="busy() || chatHistoryState() !== 'ready' || !chatMessages().length"
                  (click)="clearChatDialog.open()"
                >
                  Wyczyść czat
                </button>
              }
              @if (id === 'creator-preview' && !layout.isCollapsed()) {
                <div class="join" role="group" aria-label="Wersja podglądu">
                  <button
                    type="button"
                    class="btn btn-sm join-item px-2"
                    [class.btn-primary]="previewMode() === 'draft'"
                    [attr.aria-pressed]="previewMode() === 'draft'"
                    (click)="showDraft()"
                  >
                    Szkic
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm join-item px-2"
                    [class.btn-primary]="previewMode() === 'published'"
                    [attr.aria-pressed]="previewMode() === 'published'"
                    [disabled]="!published() || previewLoading()"
                    [attr.title]="published() ? null : 'Miejsce nie jest opublikowane'"
                    (click)="showPublished()"
                  >
                    Opublikowane
                  </button>
                </div>
              }
              <button
                #toggleButton
                type="button"
                class="btn btn-ghost btn-square btn-sm"
                data-panel-toggle
                [attr.aria-controls]="id + '-body'"
                [attr.aria-expanded]="!layout.isCollapsed()"
                [attr.aria-label]="
                  (layout.isCollapsed() ? 'Otwórz panel: ' : 'Zamknij panel: ') + title
                "
                [title]="(layout.isCollapsed() ? 'Otwórz panel: ' : 'Zamknij panel: ') + title"
                (click)="togglePanel(layout, toggleButton)"
              >
                <svg
                  class="size-5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.75"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  @if (!layout.isCollapsed()) {
                    <path d="m6 6 12 12M18 6 6 18" />
                  } @else if (id === 'creator-ai') {
                    <path d="M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H8l-5 4V7a2 2 0 0 1 2-2Z" />
                    <path d="M8 11h.01M12 11h.01M16 11h.01" stroke-width="2.5" />
                  } @else if (id === 'creator-edit') {
                    <path d="m14 6 4 4M4 20l5-1 11-11a2.8 2.8 0 0 0-4-4L5 15l-1 5Z" />
                  } @else {
                    <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z" />
                    <circle cx="12" cy="12" r="3" />
                  }
                </svg>
              </button>
            </div>
          </div>
        </ng-template>
        <div
          #panelWorkspace
          class="mt-5 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto min-[1100px]:flex-row min-[1100px]:gap-0 min-[1100px]:overflow-visible"
        >
          <section
            id="creator-ai"
            appPanelLayout
            #aiLayout="panelLayout"
            [widthLimit]="panelLimits().ai"
            [equalThirds]="true"
            [collapseOnSmallScreens]="true"
            preferenceKey="historyczny-rybnik.creator-ai.v1"
            class="creator-panel flex min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-box border border-base-300 bg-base-100 min-[1100px]:w-(--panel-width)"
            [class.self-start]="aiLayout.isCollapsed()"
            [class.creator-panel-fill]="
              !aiLayout.isCollapsed() && editLayout.isCollapsed() && previewLayout.isCollapsed()
            "
            [style.width]="aiLayout.isCollapsed() ? 'var(--panel-width)' : null"
          >
            <ng-container
              *ngTemplateOutlet="
                panelHeader;
                context: { id: 'creator-ai', title: 'AI', layout: aiLayout }
              "
            />
            <div
              id="creator-ai-body"
              class="flex min-h-0 flex-1 flex-col"
              [hidden]="aiLayout.isCollapsed()"
            >
              <div
                #chatScroll
                role="log"
                aria-label="Rozmowa z AI"
                class="min-h-0 flex-1 space-y-2 overflow-y-auto min-[1100px]:overscroll-contain px-4 py-3"
              >
                @if (chatHistoryState() === 'loading') {
                  <p class="text-sm" role="status">Wczytywanie rozmowy…</p>
                } @else if (chatHistoryState() === 'error') {
                  <p class="text-sm" role="alert">
                    Nie udało się wczytać rozmowy.
                    <button class="btn btn-sm" (click)="loadChatHistory()">Ponów</button>
                  </p>
                } @else if (chatHistoryTruncated()) {
                  <p class="text-sm">Część starszej historii może być już niedostępna.</p>
                }
                @for (turn of visibleChatMessages(); track $index) {
                  @if (turn.role === 'user') {
                    <div class="chat chat-end">
                      <p class="chat-header mb-1 text-xs font-semibold">
                        Ty
                        @if (turn.incomplete) {
                          <span class="text-error-content">· Wysyłka nieukończona</span>
                        }
                      </p>
                      <div
                        class="chat-bubble chat-bubble-primary [overflow-wrap:anywhere] [&_a]:underline"
                        [innerHTML]="renderUserMessage(turn.text)"
                      ></div>
                    </div>
                  } @else {
                    <div class="chat chat-start">
                      <p class="chat-header mb-1 text-xs font-semibold">AI</p>
                      <div class="chat-bubble bg-base-200 text-base-content">
                        @if (turn.streaming) {
                          <div class="whitespace-pre-wrap [overflow-wrap:anywhere]">
                            {{ turn.text }}
                          </div>
                        } @else {
                          <div
                            class="space-y-2 [overflow-wrap:anywhere] [&_a]:underline [&_code]:rounded [&_code]:bg-base-300 [&_code]:px-1 [&_li]:my-1 [&_ol]:list-decimal [&_ol]:ps-5 [&_pre]:whitespace-pre-wrap [&_ul]:list-disc [&_ul]:ps-5"
                            [innerHTML]="turn.html"
                          ></div>
                          @if (turn.saved) {
                            <p class="mt-2 text-sm font-semibold">Zapisano zmiany w szkicu.</p>
                          }
                          @if (turn.sources.length) {
                            <details class="mt-2 text-xs">
                              <summary class="cursor-pointer">Odczyt źródeł</summary>
                              <ul class="mt-1 list-disc space-y-1 ps-4">
                                @for (event of turn.sources; track $index) {
                                  <li>
                                    {{ event.text }}
                                    @if (event.usage; as usage) {
                                      <p>
                                        Czas analizy
                                        {{ usage.elapsedMs / 1000 | number: '1.1-2' }} s
                                        @if (usage.inputTokens !== null) {
                                          · Tokeny z cache {{ usage.cachedInputTokens | number }} z
                                          {{ usage.inputTokens | number }} wejściowych
                                        }
                                        @if (usage.costUsd !== null) {
                                          · Szacunek analizy
                                          {{ formatCost(usage.costUsd) }}
                                        }
                                      </p>
                                    }
                                  </li>
                                }
                              </ul>
                            </details>
                          }
                          <p class="mt-2 text-xs">
                            Szacunek odpowiedzi: {{ formatCost(turn.totalCostUsd) }}
                            @if (!turn.costComplete) {
                              (niepełne dane)
                            }
                          </p>
                        }
                      </div>
                    </div>
                  }
                }
                @for (event of chatSources(); track $index) {
                  <p class="text-sm [overflow-wrap:anywhere]">{{ event.text }}</p>
                }
                @if (chatProgress()) {
                  <p class="text-sm" role="status">{{ chatProgress() }}</p>
                }
                @if (chatError()) {
                  <p
                    class="rounded-box bg-error px-3 py-2 text-sm font-medium text-error-content"
                    role="alert"
                  >
                    {{ chatError() }}
                  </p>
                }
              </div>
              <app-creator-sources [draftId]="draft()!.id" [blocked]="busy()" />
              <div class="shrink-0 space-y-2 border-t border-base-300 bg-base-100 p-3">
                <label class="flex w-fit cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    class="checkbox checkbox-sm checkbox-primary"
                    [checked]="chatWebSearch()"
                    [attr.aria-describedby]="chatWebSearch() ? 'creator-search-help' : null"
                    (change)="chatWebSearch.set($any($event.target).checked)"
                  />
                  Szukaj w internecie
                </label>
                @if (chatWebSearch()) {
                  <p id="creator-search-help" class="text-xs">
                    Podaj w wiadomości publiczny temat do wyszukania w Google.
                  </p>
                }
                <form class="flex items-end gap-2" (submit)="$event.preventDefault(); sendAi()">
                  <textarea
                    #chatComposer
                    class="textarea min-w-0 flex-1 resize-none"
                    rows="2"
                    aria-label="Polecenie dla AI"
                    placeholder="Napisz do AI…"
                    [value]="chatInput()"
                    [maxLength]="chatMessageLimit"
                    (input)="chatInput.set($any($event.target).value)"
                    (keydown)="onChatKeydown($event)"
                  ></textarea>
                  <button
                    type="submit"
                    class="btn btn-primary btn-sm"
                    [disabled]="chatSendBlocked() || !chatInput().trim()"
                  >
                    Wyślij
                  </button>
                </form>
                @if (chatHasCost()) {
                  <p class="text-xs">
                    Szacunek rozmowy: {{ formatCost(chatCost()) }}
                    @if (!chatCostComplete()) {
                      (niepełne dane)
                    }
                  </p>
                }
              </div>
            </div>
          </section>
          @if (
            !aiLayout.isCollapsed() && (!editLayout.isCollapsed() || !previewLayout.isCollapsed())
          ) {
            <div
              class="creator-separator"
              role="separator"
              tabindex="0"
              aria-orientation="vertical"
              aria-label="Szerokość panelu AI"
              aria-controls="creator-ai"
              [attr.aria-valuemin]="aiLayout.minWidth"
              [attr.aria-valuemax]="aiLayout.maxWidth()"
              [attr.aria-valuenow]="aiLayout.expandedWidth()"
              [attr.aria-valuetext]="aiLayout.expandedWidth() + ' pikseli'"
              aria-describedby="creator-resize-help"
              (pointerdown)="aiLayout.startResize($event)"
              (pointermove)="aiLayout.moveResize($event)"
              (pointerup)="aiLayout.stopResize($event)"
              (pointercancel)="aiLayout.stopResize($event, true)"
              (lostpointercapture)="aiLayout.stopResize($event)"
              (keydown)="aiLayout.resizeByKeyboard($event)"
              (dblclick)="aiLayout.resetWidth()"
            >
              <span aria-hidden="true"></span>
            </div>
          }
          <section
            id="creator-edit"
            appPanelLayout
            #editLayout="panelLayout"
            [collapseOnSmallScreens]="true"
            preferenceKey="historyczny-rybnik.creator-edit.v1"
            class="creator-panel flex min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-box border border-base-300 bg-base-100 min-[1100px]:w-auto"
            [class.self-start]="editLayout.isCollapsed()"
            [class.creator-panel-center]="!editLayout.isCollapsed()"
            [style.width]="editLayout.isCollapsed() ? 'var(--panel-width)' : null"
          >
            <ng-container
              *ngTemplateOutlet="
                panelHeader;
                context: { id: 'creator-edit', title: 'Edycja ręczna', layout: editLayout }
              "
            />
            <div
              id="creator-edit-body"
              class="min-h-0 flex-1 overflow-y-auto min-[1100px]:overscroll-contain px-5 pb-5"
              tabindex="0"
              [hidden]="editLayout.isCollapsed()"
            >
              <fieldset class="min-w-0" [disabled]="busy()">
                @for (key of [formRevision()]; track key) {
                  <app-draft-form
                    [initial]="draft()!.data"
                    [draftId]="draft()!.id"
                    [publicationIssues]="issues()"
                    [locked]="busy()"
                  />
                }
              </fieldset>
            </div>
          </section>
          @if (!editLayout.isCollapsed() && !previewLayout.isCollapsed()) {
            <div
              class="creator-separator"
              role="separator"
              tabindex="0"
              aria-orientation="vertical"
              aria-label="Szerokość podglądu"
              aria-controls="creator-preview"
              [attr.aria-valuemin]="previewLayout.minWidth"
              [attr.aria-valuemax]="previewLayout.maxWidth()"
              [attr.aria-valuenow]="previewLayout.expandedWidth()"
              [attr.aria-valuetext]="previewLayout.expandedWidth() + ' pikseli'"
              aria-describedby="creator-resize-help"
              (pointerdown)="previewLayout.startResize($event)"
              (pointermove)="previewLayout.moveResize($event)"
              (pointerup)="previewLayout.stopResize($event)"
              (pointercancel)="previewLayout.stopResize($event, true)"
              (lostpointercapture)="previewLayout.stopResize($event)"
              (keydown)="previewLayout.resizeByKeyboard($event)"
              (dblclick)="previewLayout.resetWidth()"
            >
              <span aria-hidden="true"></span>
            </div>
          }
          <section
            id="creator-preview"
            appPanelLayout
            #previewLayout="panelLayout"
            side="right"
            [widthLimit]="panelLimits().preview"
            [equalThirds]="true"
            [collapseOnSmallScreens]="true"
            preferenceKey="historyczny-rybnik.creator-preview.v1"
            class="creator-panel flex min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-box border border-base-300 bg-base-100 min-[1100px]:w-(--panel-width)"
            [class.self-start]="previewLayout.isCollapsed()"
            [class.creator-panel-fill]="!previewLayout.isCollapsed() && editLayout.isCollapsed()"
            [style.width]="previewLayout.isCollapsed() ? 'var(--panel-width)' : null"
          >
            <ng-container
              *ngTemplateOutlet="
                panelHeader;
                context: { id: 'creator-preview', title: 'Podgląd', layout: previewLayout }
              "
            />
            <div
              id="creator-preview-body"
              class="min-h-0 flex-1 overflow-y-auto min-[1100px]:overscroll-contain p-5"
              [hidden]="previewLayout.isCollapsed()"
            >
              @if (previewLoading()) {
                <p role="status">Wczytywanie wersji opublikowanej…</p>
              }
              @if (previewError()) {
                <p role="alert" class="alert alert-error mt-3">
                  Nie udało się pobrać wersji opublikowanej.
                  <button type="button" class="btn btn-sm" (click)="showPublished()">Ponów</button>
                </p>
              }
              @if (previewMode() === 'draft' && !preview()) {
                <section
                  class="card rounded-box border border-dashed border-base-300 bg-base-200"
                  aria-labelledby="creator-empty-preview-title"
                >
                  <div class="card-body p-5">
                    <h3 id="creator-empty-preview-title" class="card-title">Dodaj miejsce</h3>
                    <p>
                      Wpisz nazwę w edycji ręcznej albo opisz miejsce w panelu AI. Tutaj zobaczysz
                      podgląd po zapisaniu szkicu.
                    </p>
                    <div class="card-actions">
                      <button
                        type="button"
                        class="btn btn-primary btn-sm"
                        [disabled]="busy()"
                        (click)="focusIssue(['name'])"
                      >
                        Uzupełnij dane
                      </button>
                    </div>
                  </div>
                </section>
              } @else {
                <app-place-details-panel
                  [place]="previewMode() === 'draft' ? preview() : publishedPreview()"
                  [showEmptyMentions]="false"
                />
              }
            </div>
          </section>
        </div>
      }
    </main>`,
})
export class CreatorDraft {
  readonly creator = inject(Creator);
  private readonly injector = inject(Injector);
  private readonly aiLayout = viewChild<PanelLayout>('aiLayout');
  private readonly editLayout = viewChild<PanelLayout>('editLayout');
  private readonly previewLayout = viewChild<PanelLayout>('previewLayout');
  private readonly panelWorkspace = viewChild<ElementRef<HTMLElement>>('panelWorkspace');
  private readonly workspaceWidth = signal(840);
  readonly panelLimits = computed(() => {
    const ai = this.aiLayout();
    const edit = this.editLayout();
    const preview = this.previewLayout();
    if (!ai || !edit || !preview) return { ai: 280, preview: 280 };

    const aiOpen = !ai.isCollapsed();
    const editOpen = !edit.isCollapsed();
    const previewOpen = !preview.isCollapsed();
    const sideSpace =
      this.workspaceWidth() -
      (editOpen ? edit.minWidth : edit.panelWidth()) -
      (aiOpen ? 0 : ai.panelWidth()) -
      (previewOpen ? 0 : preview.panelWidth()) -
      (aiOpen && (editOpen || previewOpen) ? SEPARATOR_WIDTH : 0) -
      (editOpen && previewOpen ? SEPARATOR_WIDTH : 0);

    if (!aiOpen || !previewOpen) return { ai: sideSpace, preview: sideSpace };
    if (!editOpen) {
      const aiLimit = sideSpace - preview.minWidth;
      const aiWidth = Math.max(ai.minWidth, Math.min(aiLimit, ai.requestedWidth()));
      return { ai: aiLimit, preview: sideSpace - aiWidth };
    }

    // Fit saved widths to the workspace before calculating how far each handle can move.
    const previewReserve = Math.min(
      preview.requestedWidth(),
      Math.max(preview.minWidth, Math.floor(sideSpace / 2)),
    );
    const aiWidth = Math.max(
      ai.minWidth,
      Math.min(ai.requestedWidth(), sideSpace - previewReserve),
    );
    const previewWidth = Math.min(preview.requestedWidth(), sideSpace - aiWidth);
    return { ai: sideSpace - previewWidth, preview: sideSpace - aiWidth };
  });
  private readonly publicPlaces = inject(PublicPlaces);
  readonly previewMode = signal<'draft' | 'published'>('draft');
  readonly previewLoading = signal(false);
  readonly previewError = signal(false);
  readonly publishedPreview = signal<Place | null>(null);
  private previewRequest = 0;
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private deleted = false;
  readonly draft = signal<Draft | null>(null);
  readonly savedData = signal<Draft['data'] | null>(null);
  readonly preview = computed(() => {
    const data = this.savedData();
    return data ? draftPreview(data) : null;
  });
  readonly error = signal(false);
  readonly published = signal(false);
  readonly placeStatus = signal<'draft' | 'modified' | 'published' | 'unknown'>('unknown');
  readonly formRevision = signal(0);
  readonly busy = signal(false);
  readonly chatMessageLimit = AI_MESSAGE_LIMIT;
  readonly chatInput = signal('');
  readonly chatHistoryState = signal<'loading' | 'ready' | 'error' | 'clearing'>('loading');
  readonly chatHistoryTruncated = signal(false);
  private readonly streamedChatText = signal('');
  readonly chatWebSearch = signal(false);
  readonly chatMessages = signal<ChatMessage[]>([]);
  private readonly pendingChatMessage = signal<ChatUserMessage | null>(null);
  private readonly chatComposer = viewChild<ElementRef<HTMLTextAreaElement>>('chatComposer');
  private readonly chatScroll = viewChild<ElementRef<HTMLElement>>('chatScroll');
  readonly visibleChatMessages = computed<(ChatMessage | ChatModelStream)[]>(() => {
    const messages = this.chatMessages();
    const pending = this.pendingChatMessage();
    if (!pending) return messages;
    const text = this.streamedChatText();
    return text
      ? [...messages, pending, { role: 'model', text, streaming: true }]
      : [...messages, pending];
  });
  readonly chatError = signal('');
  readonly chatProgress = signal('');
  readonly chatSources = signal<SourceEvent[]>([]);
  readonly sourcePanel = viewChild(CreatorSources);
  readonly chatCost = computed(() =>
    this.chatMessages().reduce(
      (total, turn) => total + (turn.role === 'model' ? turn.totalCostUsd : 0),
      0,
    ),
  );
  readonly chatHasCost = computed(() => this.chatMessages().some((turn) => turn.role === 'model'));
  readonly chatCostComplete = computed(() =>
    this.chatMessages().every((turn) => turn.role === 'user' || turn.costComplete),
  );
  readonly chatSendBlocked = computed(
    () =>
      this.busy() ||
      this.chatHistoryState() !== 'ready' ||
      !!this.sourcePanel()?.loading() ||
      !!this.sourcePanel()?.working() ||
      !this.form()?.ready() ||
      !!this.form()?.uploading(),
  );
  private chatController: AbortController | null = null;
  readonly action = signal<'publish' | 'restore' | 'unpublish' | 'delete'>('publish');
  readonly operationMessage = signal('');
  readonly issues = signal<Array<{ path: string[]; message: string }>>([]);
  readonly actionTitle = computed(
    () =>
      ({
        publish: 'Publikuj',
        restore: 'Przywróć szkic do wersji opublikowanej',
        unpublish: 'Wycofaj z publikacji',
        delete: 'Usuń szkic',
      })[this.action()],
  );
  readonly actionMessage = computed(
    () =>
      ({
        publish: 'Czy na pewno opublikować zapisany szkic?',
        delete:
          'Szkic i przypisane do niego prywatne źródła zostaną usunięte. Tej operacji nie można cofnąć.',
        restore:
          'Nieopublikowane zmiany w szkicu zostaną utracone. Szkic będzie zawierał aktualną wersję opublikowaną.',
        unpublish:
          'Miejsce zniknie z mapy, wyszukiwarki i publicznej karty. Szkic pozostanie; przesłane obrazy nadal będą dostępne pod bezpośrednimi adresami.',
      })[this.action()],
  );
  private readonly actionDialog = viewChild.required<ConfirmDialog>('actionDialog');
  readonly saveState = signal<'saved' | 'dirty' | 'saving' | 'error'>('saved');
  readonly statusText = () =>
    ({
      saved: 'Szkic zapisany',
      dirty: 'Niezapisane zmiany',
      saving: 'Zapisywanie…',
      error: 'Nie udało się zapisać',
    })[this.saveState()];
  readonly form = viewChild(DraftForm);
  private readonly dialog = viewChild.required(ConfirmDialog);
  private readonly account = inject(Account);
  private baseline: string | null = null;
  private latest: Draft['data'] | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending: Promise<void> | null = null;
  private resolveLeave: ((allow: boolean) => void) | null = null;
  constructor() {
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.timer);
      this.chatController?.abort();
    });
    afterNextRender(() => void this.load());
    effect((onCleanup) => {
      const workspace = this.panelWorkspace()?.nativeElement;
      if (!workspace) return;
      const updateWidth = () => this.workspaceWidth.set(workspace.clientWidth);
      updateWidth();
      const observer = new ResizeObserver(updateWidth);
      observer.observe(workspace);
      onCleanup(() => observer.disconnect());
    });
    afterRenderEffect({
      earlyRead: () => {
        this.visibleChatMessages();
        this.chatProgress();
        this.chatSources();
        this.chatError();
        if (this.aiLayout()?.isCollapsed()) return;
        const element = this.chatScroll()?.nativeElement;
        return element && { element, bottom: element.scrollHeight };
      },
      write: (position) => {
        const target = position();
        if (target) target.element.scrollTop = target.bottom;
      },
    });
    effect(() => {
      if (!this.chatProgress()) this.captureChanges();
    });
  }
  renderUserMessage(text: string): string {
    return renderChatMarkdown(text);
  }
  protected formatCost(costUsd: number): string {
    return `${(costUsd * PLN_PER_USD).toFixed(2)}zł`;
  }
  togglePanel(layout: PanelLayout, button: HTMLButtonElement): void {
    layout.toggle();
    afterNextRender(() => button.scrollIntoView({ block: 'nearest', inline: 'nearest' }), {
      injector: this.injector,
    });
  }
  onChatKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    void this.sendAi();
  }

  private applyChatHistory(history: ChatHistory): void {
    this.chatMessages.set(
      history.turns.flatMap((turn): ChatMessage[] => [
        { role: 'user', text: turn.message },
        {
          role: 'model',
          html: renderChatMarkdown(turn.text),
          totalCostUsd: turn.costUsd + (turn.searchQueries ?? 0) * WEB_SEARCH_QUERY_RATE_USD,
          costComplete: turn.costComplete && turn.searchQueries !== null,
          saved: turn.saved,
          sources: turn.sources,
        },
      ]),
    );
    this.chatHistoryTruncated.set(history.truncated);
  }

  async loadChatHistory(): Promise<void> {
    const draft = this.draft();
    if (!draft) return;
    this.chatHistoryState.set('loading');
    try {
      this.applyChatHistory(await this.creator.chatHistory(draft.id));
      this.chatHistoryState.set('ready');
    } catch {
      this.chatHistoryState.set('error');
    }
  }

  async clearChat(): Promise<void> {
    const draft = this.draft();
    if (!draft || this.busy() || this.chatHistoryState() !== 'ready') return;
    this.chatHistoryState.set('clearing');
    this.chatError.set('');
    try {
      this.applyChatHistory(await this.creator.clearChat(draft.id));
      this.chatSources.set([]);
      this.chatComposer()?.nativeElement.focus({ preventScroll: true });
    } catch {
      this.chatError.set('Nie udało się wyczyścić czatu. Spróbuj ponownie.');
    } finally {
      this.chatHistoryState.set('ready');
    }
  }

  async sendAi(): Promise<void> {
    const input = this.chatInput();
    const message = input.trim();
    const draft = this.draft();
    if (!draft || !message || this.chatSendBlocked()) return;

    const webSearch = this.chatWebSearch();
    this.busy.set(true);
    const turn: ChatUserMessage = { role: 'user', text: message };
    this.pendingChatMessage.set(turn);
    this.chatInput.set('');
    this.chatComposer()?.nativeElement.focus({ preventScroll: true });
    this.chatError.set('');
    this.chatSources.set([]);
    const controller = new AbortController();
    this.chatController = controller;
    this.streamedChatText.set('');
    let started = false;
    try {
      this.captureChanges();
      await this.flush();
      if (controller.signal.aborted) return;
      if (this.saveState() !== 'saved') {
        this.chatError.set('Zapisz poprawnie ręczne zmiany przed uruchomieniem AI.');
        return;
      }
      started = true;
      this.chatProgress.set('Uruchamiam AI…');
      const result = await this.creator.chat(
        {
          id: draft.id,
          message,
          includeHistory: true,
          ...(webSearch ? { webSearch } : {}),
        },
        (event) => {
          if (event.type === 'progress') this.chatProgress.set(event.text);
          else if (event.type === 'text') this.streamedChatText.update((text) => text + event.text);
          else if (event.type === 'source') this.chatSources.update((items) => [...items, event]);
          else if (event.type === 'saved') this.applyAiDraft(event.data);
        },
        controller.signal,
      );
      if (!result.history) throw new Error('Chat history missing');
      this.pendingChatMessage.set(null);
      this.streamedChatText.set('');
      this.applyChatHistory(result.history);
      this.chatSources.set([]);
      await this.refreshPlaceStatus();
    } catch {
      if (started && !controller.signal.aborted) {
        controller.abort();
        this.chatError.set('AI nie ukończyło pracy. Pobieram ostatni zapis szkicu.');
        try {
          const saved = await this.creator.open(draft.id);
          this.applyAiDraft(saved.data);
          await this.refreshPlaceStatus();
          this.chatError.set('AI nie ukończyło pracy. Widoczny jest ostatni zapis szkicu.');
        } catch {
          this.chatError.set('Nie udało się odczytać szkicu. Odśwież edytor przed dalszą pracą.');
          this.placeStatus.set('unknown');
          this.error.set(true);
        }
      }
    } finally {
      this.chatController = null;
      if (this.pendingChatMessage()) {
        if (this.chatInput() === '') this.chatInput.set(input);
        else this.chatMessages.update((turns) => [...turns, { ...turn, incomplete: true }]);
      }
      this.pendingChatMessage.set(null);
      this.streamedChatText.set('');
      this.chatProgress.set('');
      this.busy.set(false);
    }
  }

  private applyAiDraft(data: Draft['data']): void {
    this.baseline = null;
    this.issues.set([]);
    this.savedData.set(data);
    this.draft.update((current) => current && { ...current, data });
    this.formRevision.update((revision) => revision + 1);
    this.previewMode.set('draft');
  }

  private captureChanges(): void {
    const form = this.form();
    const draft = this.draft();
    if (!form || !draft || !form.ready()) return;
    const value = form.value(draft.data);
    const serialized = JSON.stringify(value);
    if (this.baseline === null) {
      this.baseline = serialized;
      return;
    }
    if (serialized === this.baseline) return;
    this.baseline = serialized;
    this.latest = value;
    if (this.issues().length) this.validateForPublication(value);
    this.saveState.set('dirty');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), 500);
  }
  private hasInvalidDates(): boolean {
    const form = this.form();
    return !!form && form.invalidDates();
  }
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    if (this.pending) {
      await this.pending;
      if (this.saveState() === 'error') return;
    }
    if (!this.latest) return;
    if (this.hasInvalidDates()) {
      this.saveState.set('dirty');
      return;
    }
    const data = this.latest;
    this.latest = null;
    this.saveState.set('saving');
    this.pending = this.creator
      .save(this.draft()!.id, data)
      .then(async () => {
        this.savedData.set(data);
        await this.refreshPlaceStatus();
        this.saveState.set(this.latest ? 'dirty' : 'saved');
      })
      .catch(() => {
        this.latest ??= data;
        this.saveState.set('error');
      })
      .finally(() => {
        this.pending = null;
      });
    await this.pending;
    if (this.latest && this.saveState() !== 'error') await this.flush();
  }
  retry(): void {
    void this.flush();
  }
  async canLeave(): Promise<boolean> {
    if (this.deleted) return true;
    if (this.account.authorizationReady() && !this.account.admin()) return true;
    if (this.chatController) return false;
    if (this.form()?.uploading()) return false;
    this.captureChanges();
    await this.flush();
    if (this.saveState() === 'saved') return true;
    return new Promise((resolve) => {
      this.resolveLeave = resolve;
      this.dialog().open();
    });
  }
  confirmLeave(confirmed: boolean): void {
    this.resolveLeave?.(confirmed);
    this.resolveLeave = null;
  }
  private validateForPublication(data: Draft['data']): boolean {
    const now = new Date().toISOString();
    const result = validatePublication(this.draft()!.id, data, now, now);
    if (result.success) {
      this.issues.set([]);
      return true;
    }
    this.issues.set(
      result.error.issues.map((issue) => {
        const path = issue.path.map(String);
        const label: Record<string, string> = {
          name: 'Nazwa',
          slug: 'Slug',
          description: 'Opis',
          tags: 'Tagi',
          documentedPeriod: 'Udokumentowany okres',
          mentions: 'Wzmianka',
          materials: 'Materiał',
          location: 'Lokalizacja',
          historicalAddress: 'Adres historyczny',
        };
        const suffix = path[1] && /^\d+$/.test(path[1]) ? ` ${Number(path[1]) + 1}` : '';
        const field: Record<string, string> = {
          title: 'tytuł',
          description: 'opis',
          sourceUrl: 'link do źródła',
          publicationDate: 'data publikacji',
          documentedDate: 'data zdarzenia',
          alt: 'tekst alternatywny',
          date: 'data',
          materialIds: 'powiązane materiały',
        };
        const detail = path[2] && field[path[2]] ? ` — ${field[path[2]]}` : '';
        return {
          path,
          message: `${label[path[0]] ?? 'Dane miejsca'}${suffix}${detail}: uzupełnij lub popraw wartość.`,
        };
      }),
    );
    return false;
  }
  focusIssue(path: string[]): void {
    const layout = this.editLayout();
    if (layout?.isCollapsed()) {
      layout.expand();
      afterNextRender(() => this.focusIssue(path), { injector: this.injector });
      return;
    }
    const root = document.querySelector('app-draft-form');
    const entry =
      path[1] && /^\d+$/.test(path[1])
        ? root?.querySelector<HTMLElement>(`[data-entry="${path[0]}-${path[1]}"]`)
        : null;
    const field =
      entry && path[2] ? entry.querySelector<HTMLElement>(`[data-field="${path[2]}"]`) : null;
    const el = field ?? entry ?? root?.querySelector<HTMLElement>(`[data-validation="${path[0]}"]`);
    if (!el) return;
    for (let parent = el.parentElement; parent; parent = parent.parentElement)
      if (parent instanceof HTMLDetailsElement) parent.open = true;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    (el.matches('input,textarea,select,button')
      ? el
      : el.querySelector<HTMLElement>('input,textarea,select,button')
    )?.focus();
  }
  showDraft(): void {
    ++this.previewRequest;
    this.previewMode.set('draft');
    this.previewLoading.set(false);
    this.previewError.set(false);
  }
  private invalidatePublishedPreview(): void {
    ++this.previewRequest;
    this.publishedPreview.set(null);
    this.previewLoading.set(false);
  }
  async showPublished(): Promise<void> {
    const id = this.draft()?.id;
    if (!id || !this.published()) return;
    const request = ++this.previewRequest;
    this.previewMode.set('published');
    this.previewError.set(false);
    if (this.publishedPreview()) return;
    this.previewLoading.set(true);
    try {
      await this.publicPlaces.load();
      if (this.publicPlaces.status() !== 'ready') throw new Error('Catalogue unavailable');
      const summary = this.publicPlaces.summaries().find((place) => place.id === id);
      if (!summary) throw new Error('Place unavailable');
      const place = await this.publicPlaces.detail(summary.slug);
      if (!place || place.id !== id) throw new Error('Place unavailable');
      if (request === this.previewRequest) this.publishedPreview.set(place);
    } catch {
      if (request === this.previewRequest) this.previewError.set(true);
    } finally {
      if (request === this.previewRequest) this.previewLoading.set(false);
    }
  }
  async requestPublish(): Promise<void> {
    if (this.busy() || this.form()?.uploading()) return;
    this.operationMessage.set('');
    this.captureChanges();
    await this.flush();
    if (this.saveState() !== 'saved' || !this.savedData()) {
      this.operationMessage.set('Najpierw zapisz szkic i popraw błędy dat.');
      return;
    }
    if (!this.validateForPublication(this.savedData()!)) return;
    this.busy.set(true);
    try {
      const result = await this.creator.validatePublication(this.draft()!.id, this.savedData()!);
      if (!result.ok) {
        this.showServerIssues(result.issues);
        return;
      }
    } catch {
      this.operationMessage.set('Nie udało się sprawdzić szkicu. Spróbuj ponownie.');
      return;
    } finally {
      this.busy.set(false);
    }
    this.requestAction('publish');
  }
  private showServerIssues(issues: Array<{ path: string[]; code: string }>): void {
    this.issues.set(
      issues.map((i) => ({
        path: i.path,
        message:
          i.code === 'slug_taken'
            ? 'Slug: ten adres jest już zajęty.'
            : i.code === 'slug_changed'
              ? 'Slug: nie można zmienić adresu istniejącego miejsca.'
              : `Popraw dane: ${i.path.join(' / ')}`,
      })),
    );
  }
  requestAction(action: 'publish' | 'restore' | 'unpublish' | 'delete'): void {
    if (this.busy() || this.sourcePanel()?.working()) return;
    this.action.set(action);
    this.busy.set(true);
    this.actionDialog().open();
  }
  async confirmAction(confirmed: boolean): Promise<void> {
    if (!confirmed || !this.draft()) {
      this.busy.set(false);
      return;
    }
    this.operationMessage.set('');
    try {
      if (this.action() === 'restore' || this.action() === 'delete') {
        clearTimeout(this.timer);
        if (this.pending) await this.pending;
        clearTimeout(this.timer);
        this.latest = null;
      } else {
        this.captureChanges();
        await this.flush();
        if (this.saveState() !== 'saved' || !this.savedData()) throw new Error('save');
      }
      const id = this.draft()!.id;
      if (this.action() === 'publish') {
        if (!this.validateForPublication(this.savedData()!)) return;
        const result = await this.creator.publish(id, this.savedData()!);
        if (!result.ok) {
          this.showServerIssues(result.issues);
          return;
        }
        this.published.set(true);
        this.placeStatus.set('published');
        this.invalidatePublishedPreview();
        if (this.previewMode() === 'published') await this.showPublished();
      } else if (this.action() === 'restore') {
        await this.creator.restore(id);
        this.baseline = null;
        this.latest = null;
        this.savedData.set(null);
        this.draft.set(null);
        this.formRevision.update((value) => value + 1);
        this.issues.set([]);
        this.saveState.set('saved');
        await this.load();
        this.invalidatePublishedPreview();
        if (this.previewMode() === 'published') await this.showPublished();
      } else if (this.action() === 'delete') {
        await this.creator.remove(id);
        this.deleted = true;
        await this.router.navigate(['/kreator']);
      } else {
        await this.creator.unpublish(id);
        this.published.set(false);
        this.placeStatus.set('draft');
        this.invalidatePublishedPreview();
        this.showDraft();
      }
    } catch {
      this.operationMessage.set(
        'Nie udało się potwierdzić operacji. Sprawdź stan miejsca przed ponowieniem.',
      );
    } finally {
      this.busy.set(false);
    }
  }
  async refreshPlaceStatus(): Promise<void> {
    const id = this.draft()?.id;
    if (!id) return;
    try {
      const item = (await this.creator.list()).find((place) => place.id === id);
      if (!item) throw new Error('Place unavailable');
      this.placeStatus.set(item.status);
      this.published.set(item.status !== 'draft');
    } catch {
      this.placeStatus.set('unknown');
    }
  }
  async load(): Promise<void> {
    this.error.set(false);
    try {
      const draft = await this.creator.open(this.route.snapshot.paramMap.get('id') ?? '');
      const items = await this.creator.list();
      const item = items.find((place) => place.id === draft.id);
      if (!item) throw new Error('Place unavailable');
      this.placeStatus.set(item.status);
      this.published.set(item.status !== 'draft');
      this.savedData.set(draft.data);
      this.draft.set(draft);
      void this.loadChatHistory();
    } catch {
      this.error.set(true);
    }
  }
}
