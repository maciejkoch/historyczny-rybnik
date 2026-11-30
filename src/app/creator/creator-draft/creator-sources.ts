import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { SOURCE_MIME_TYPES } from '../../../../functions/src/contracts/creator-source.mjs';
import { ConfirmDialog } from '../../shared/confirm-dialog/confirm-dialog';
import { Creator, CreatorSource } from '../creator';

interface SourceUpload {
  id: string;
  file: File;
  error: string;
}

@Component({
  selector: 'app-creator-sources',
  host: { class: 'block shrink-0 border-t border-base-300' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmDialog],
  template: `
    <div class="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
      <button
        type="button"
        class="btn btn-ghost btn-sm"
        aria-controls="creator-source-list"
        [attr.aria-expanded]="expanded()"
        (click)="expanded.set(!expanded())"
      >
        Źródła ({{ sources().length }})
      </button>
      <button
        type="button"
        class="btn btn-outline btn-sm"
        [disabled]="disabled()"
        (click)="picker.click()"
      >
        Dodaj źródła
      </button>
      <input #picker type="file" hidden multiple [accept]="accept" (change)="select(picker)" />
    </div>
    <div
      id="creator-source-list"
      class="max-h-[min(12rem,30dvh)] overflow-y-auto overscroll-contain px-4 pb-3 text-sm"
      [hidden]="!expanded()"
    >
      @if (loading()) {
        <p role="status">Wczytywanie źródeł…</p>
      } @else if (loadError()) {
        <p role="alert" class="rounded-box bg-error px-3 py-2 font-medium text-error-content">
          Nie udało się pobrać listy źródeł.
        </p>
        <button type="button" class="btn btn-sm mt-1" [disabled]="disabled()" (click)="load()">
          Ponów
        </button>
      } @else if (!sources().length && !uploads().length) {
        <p>Brak prywatnych źródeł. Możesz dodać PDF do 20 MiB albo JPEG, PNG lub WebP do 8 MiB.</p>
      }
      @if (removeError()) {
        <p role="alert" class="rounded-box bg-error px-3 py-2 font-medium text-error-content">
          {{ removeError() }}
        </p>
      }
      <ul class="divide-y divide-base-300">
        @for (source of visibleSources(); track source.id) {
          <li class="flex items-start justify-between gap-2 py-2">
            <div class="min-w-0 [overflow-wrap:anywhere]">
              <span>{{ source.name }}</span>
              @if (source.pages) {
                <span class="block text-xs">PDF · liczba stron {{ source.pages }}</span>
              }
              @switch (source.status) {
                @case ('uploading') {
                  <p>Operacja przesyłania jest otwarta.</p>
                }
                @case ('failed') {
                  <p class="font-medium text-error-content">Przesyłanie nie powiodło się.</p>
                }
                @case ('deleting') {
                  <p class="font-medium text-error-content">Usuwanie wymaga ponowienia.</p>
                }
              }
            </div>
            <button
              type="button"
              class="btn btn-ghost btn-xs shrink-0"
              [disabled]="disabled()"
              [attr.aria-label]="'Usuń źródło ' + source.name"
              (click)="confirmRemove(source)"
            >
              {{ source.status === 'deleting' ? 'Ponów usuwanie' : 'Usuń' }}
            </button>
          </li>
        }
        @for (upload of uploads(); track upload.id) {
          <li class="py-2 [overflow-wrap:anywhere]">
            <p>{{ upload.file.name }}</p>
            @if (upload.error) {
              <p role="alert" class="rounded-box bg-error px-3 py-2 font-medium text-error-content">
                {{ upload.error }}
              </p>
              <div class="mt-1 flex flex-wrap gap-2">
                <button
                  type="button"
                  class="btn btn-xs"
                  [disabled]="disabled()"
                  (click)="uploadFiles([upload])"
                >
                  Ponów
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-xs"
                  [disabled]="disabled()"
                  (click)="discard(upload)"
                >
                  Usuń
                </button>
              </div>
            } @else {
              <p role="status">
                <span class="loading loading-spinner loading-xs" aria-hidden="true"></span>
                {{ activeUpload() === upload.id ? 'Przesyłanie…' : 'Oczekuje na przesłanie…' }}
              </p>
            }
          </li>
        }
      </ul>
    </div>
    <app-confirm-dialog
      title="Usuń prywatne źródło"
      [message]="'Usunąć plik „' + (selected()?.name ?? '') + '” ze źródeł tego miejsca?'"
      confirmLabel="Usuń źródło"
      [destructive]="true"
      (closed)="remove($event)"
    />
  `,
})
export class CreatorSources {
  private readonly creator = inject(Creator);
  private readonly dialog = viewChild.required(ConfirmDialog);
  readonly draftId = input.required<string>();
  readonly blocked = input(false);
  readonly accept = SOURCE_MIME_TYPES.join(',');
  readonly expanded = signal(false);
  readonly loading = signal(true);
  readonly loadError = signal(false);
  readonly sources = signal<CreatorSource[]>([]);
  readonly uploads = signal<SourceUpload[]>([]);
  readonly selected = signal<CreatorSource | null>(null);
  readonly activeUpload = signal('');
  readonly removeError = signal('');
  private readonly mutating = signal(false);
  readonly working = computed(() => this.mutating() || this.selected() !== null);
  readonly disabled = computed(() => this.blocked() || this.working() || this.loading());
  readonly visibleSources = computed(() => {
    const pending = new Set(this.uploads().map(({ id }) => id));
    return this.sources().filter(({ id }) => !pending.has(id));
  });

  constructor() {
    afterNextRender(() => void this.load());
  }

  async load(): Promise<void> {
    this.loading.set(true);
    this.loadError.set(false);
    try {
      this.sources.set(await this.creator.listSources(this.draftId()));
    } catch {
      this.loadError.set(true);
      this.expanded.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  select(picker: HTMLInputElement): void {
    const files = Array.from(picker.files ?? []);
    picker.value = '';
    if (!files.length || this.disabled()) return;
    void this.uploadFiles(files.map((file) => ({ id: crypto.randomUUID(), file, error: '' })));
  }

  async uploadFiles(files: SourceUpload[]): Promise<void> {
    if (this.disabled()) return;
    this.mutating.set(true);
    this.expanded.set(true);
    const batch = new Set(files.map(({ id }) => id));
    this.uploads.update((items) => [
      ...items.filter(({ id }) => !batch.has(id)),
      ...files.map((entry) => ({ ...entry, error: '' })),
    ]);
    try {
      for (const entry of files) {
        this.activeUpload.set(entry.id);
        try {
          const source = await this.creator.uploadSource(this.draftId(), entry.id, entry.file);
          this.sources.update((items) => [...items.filter(({ id }) => id !== source.id), source]);
          this.uploads.update((items) => items.filter(({ id }) => id !== entry.id));
        } catch (error) {
          this.uploads.update((items) =>
            items.map((item) =>
              item.id === entry.id
                ? {
                    ...item,
                    error: error instanceof Error ? error.message : 'Przesyłanie nie powiodło się.',
                  }
                : item,
            ),
          );
        }
      }
    } finally {
      this.activeUpload.set('');
      this.mutating.set(false);
    }
  }

  confirmRemove(source: CreatorSource): void {
    if (this.disabled()) return;
    this.selected.set(source);
    this.dialog().open();
  }

  async remove(confirmed: boolean): Promise<void> {
    const source = this.selected();
    this.selected.set(null);
    if (confirmed && source) await this.removeFile(source.id);
  }

  async discard(upload: SourceUpload): Promise<void> {
    if (!this.disabled()) await this.removeFile(upload.id);
  }

  private async removeFile(id: string): Promise<void> {
    this.mutating.set(true);
    this.removeError.set('');
    try {
      await this.creator.removeSource(this.draftId(), id);
      this.sources.update((items) => items.filter((item) => item.id !== id));
      this.uploads.update((items) => items.filter((item) => item.id !== id));
    } catch {
      this.removeError.set('Nie udało się usunąć źródła. Ponów usuwanie.');
    } finally {
      this.mutating.set(false);
    }
  }
}
