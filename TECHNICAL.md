# Opis techniczny

Aktualny stan kodu i konfiguracji. [CONTRIBUTING.md](CONTRIBUTING.md) określa praktyki implementacji i review. [SECURITY.md](SECURITY.md) określa obowiązujące wymagania bezpieczeństwa przy pracy i review; opis mechanizmów poniżej nie zastępuje ich weryfikacji. Materiały szczegółowe i plany są w [agent-context/reference/](agent-context/reference/README.md).

## Stos

- Angular 22.2 (core 22.2.4, CLI/build/SSR 22.2.5), TypeScript 6.0, RxJS 7.8.
- Tailwind CSS 4.3.4 i daisyUI 5.7.50; fonty Lora i Source Sans 3 z lokalnych pakietów Fontsource.
- MapLibre GL JS 6.16.0.
- Hybrydowe renderowanie: statyczne strony SSG, SSR kart miejsc w Firebase Functions i hydratacja; klasyczny Firebase Hosting.
- Node 22.23.2 z `.nvmrc`, npm 12.0.2. Dokładne zależności: `package.json` i `package-lock.json`.
- Firebase JS 12.19.0 i Zod 4.6.6; backend Firebase Functions, Firestore, Storage, Google Auth i App Check.

## Mechanizmy i struktura

- Angular generuje publiczny HTML i hydratację; mapa jest uruchamiana wyłącznie w przeglądarce.
- Trasy: `/` (mapa), `/szukaj`, `/miejsca/:slug` dla opublikowanych miejsc, `/o-nas`, `/prywatnosc` i 404. Hosting nie stosuje globalnego fallbacku SPA.
- Mapa i wyszukiwarka pobierają listę opublikowanych miejsc przez API przy otwarciu. Karta miejsca jest renderowana na serwerze z bieżących danych z Firestore; otwarte strony nie są automatycznie odświeżane. Logowanie i edycja nadal wymagają zgody Google.
- Komponenty panelu i mapy są w `src/app/atlas/` i `src/app/atlas-map/`; `src/app/places/` obsługuje modele i API miejsc, `src/app/privacy/` zgody i politykę prywatności. Stan interfejsu korzysta z Signals.
- `functions/` zawiera backend i jego testy; `functions/src/contracts/` współdzielone kontrakty. `data/` przechowuje dane do publikacji, a `infra/` konfigurację infrastruktury.
- `public/` zawiera zasoby, `scripts/` narzędzia budowania i danych, `.github/` CI. `agent-context/` zawiera współdzielone materiały pomocnicze i opisy szczegółowe w `reference/`, a ignorowany `agent-context/.local/` lokalne materiały robocze agenta.
- Backend dev działa w projekcie `historyczny-rybnik`: baza `places-dev`, bucket `historyczny-rybnik-dev-files`, codebase Functions `places-dev` i osobne konta usług dev; Auth jest wspólne. [Konfiguracja](agent-context/reference/mvp-1/faza-3-infrastruktura.md).

## Architektura frontendu

Globalny fokus klawiatury ma obrys o szerokości 1 px. Na polach formularza przylega do krawędzi.

Kreator (`/kreator`, `/kreator/:id`) działa jako SPA w przeglądarce; Hosting dev kieruje jego trasy do szkieletu CSR. Guard routingu oczekuje odczytu logowania Google i roli administratora oraz kieruje osoby bez dostępu na stronę główną; przy wylogowaniu lub utracie roli otwarty kreator jest opuszczany. Te same wymagania logowania obowiązują lokalnie; wyjątek od App Check opisuje SECURITY. Backend niezależnie sprawdza uprawnienia każdej operacji. Lista korzysta z kontenera o tej samej szerokości co „O nas”; filtruje nazwę i stan publikacji (miejsce z nieopublikowanymi zmianami należy do szkiców i opublikowanych), a każdy wiersz z ikoną głównego tagu otwiera edytor, który zajmuje pełną szerokość. Usuwanie nieopublikowanego szkicu jest w menu edytora i po potwierdzeniu wraca do listy. Trzy panele szkicu domyślnie dzielą dostępną szerokość po równo i używają mechanizmu przeciągania i klawiatury współdzielonego z mapą; ich osobne preferencje szerokości są zapisywane po zgodzie na preferencje. Od szerokości okna 1100 px rozwinięte kolumny mają minimum 280 px. Limit rozmiaru AI i Podglądu uwzględnia rzeczywistą szerokość kontenera, stan sąsiednich paneli i uchwyty. Poniżej 1100 px panele układają się pionowo. Każdy nagłówek znajduje się nad przewijaną treścią i umożliwia zwinięcie panelu do ikony również na małych ekranach. Zwijanie ukrywa treść bez niszczenia komponentów, a stan zwinięcia jest zapamiętywany po zgodzie na preferencje. Usuwanie szkicu korzysta ze współdzielonego potwierdzenia `ConfirmDialog` na natywnym dialogu i komponencie modal daisyUI. Formularz podstawowych danych korzysta z Signal Forms, zapisuje cały szkic automatycznie, wstrzymuje zapis przy niepoprawnym formacie daty okresu i pokazuje stan zapisu; nawigację przy niezapisanych zmianach obsługuje CanDeactivate. Formularz umożliwia edycję wzmianek i lokalizacji na osobnej mapie z planem historycznym i suwakiem krycia. Materiały można przesyłać, edytować i wiązać ze wzmiankami. Podgląd korzysta ze wspólnej karty miejsca i osobnego stanu ostatnio zapisanego szkicu. Pusty zapisany szkic wyświetla wskazówkę z akcją otwarcia edycji ręcznej i przejścia do nazwy. W podglądzie wspólna karta pomija nagłówek wzmianek dla pustej listy. Podgląd aktualizuje się po potwierdzeniu zapisu, także gdy kolejne zmiany nadal oczekują. Przełącznik w nagłówku Podglądu pobiera wersję opublikowaną przez publiczne API, rozpoznając miejsce po ID, i zachowuje ją w pamięci edytora; publikacja i przywracanie odświeżają podgląd, a wycofanie go usuwa. Nieopublikowane miejsca nie mają tej opcji. Nagłówek pokazuje stan publikacji na podstawie porównania zapisanego szkicu z wersją publiczną; po zapisaniu stan jest ponownie pobierany, a błąd jego odczytu blokuje publikację do ponowienia. Publikacja, przywracanie i wycofywanie wymagają potwierdzenia; walidacja publikacji używa wspólnego kontraktu miejsca, a błędy są pokazywane w formularzu. Panel AI jest dostępny do lokalnego odbioru. Podczas przetwarzania pola i przyciski edycji ręcznej są wyłączone przez natywny fieldset. Mapa lokalizacji jest nieaktywna, a przewijanie i zwijanie sekcji pozostają dostępne. Wyświetla postęp, potwierdzone zapisy i szacowany koszt odpowiedzi oraz rozmowy. Po utracie połączenia ponownie odczytuje szkic.

| Obszar | Odpowiedzialność |
| --- | --- |
| `src/main.ts`, `main.server.ts`, `app.config*.ts` | Start przeglądarki, SSG i SSR, konfiguracja Angulara, routera i hydratacji. |
| `app.routes.ts`, `app.routes.server.ts` | Trasy statyczne i parametryczna trasa SSR `/miejsca/:slug`; atlas pozostaje ładowany osobno, a reuse rozpoznaje go po `data.atlas`. |
| `app/atlas/atlas.ts` | Łączy stan trasy, wyszukiwania, wybranego miejsca i lokalizacji. Ustawia metadane, zarządza nawigacją, przewijaniem i powiększaniem skanów. |
| `app/atlas/place-*-panel.*` | Osobne widoki wyników wyszukiwania i szczegółów miejsca; panel miejsc pokazuje szkielet po 250 ms pobierania katalogu i ponowienie przy błędzie. |
| `app/atlas/panel-layout.ts` | Układ i rozmiar paneli oraz ustawienia zapamiętywane zgodnie ze zgodą użytkownika. |
| `app/atlas-map/` | Mapa i jej znaczniki. |
| `app/places/` | Typy, normalizacja wyszukiwania, klient publicznego API, konfiguracja Firebase i odczyt pozycji. `AtlasReuse` zachowuje instancję atlasu między jego trasami. |
| `app/about/` | Publiczna strona „O nas”, prerenderowana pod `/o-nas`, z metadanymi i wspólnym układem portalu. Desktop udostępnia przycisk Mapa, telefon również Znajdź miejsce. App ustawia przewinięcie okna na górę po wyrenderowaniu każdej zmiany ścieżki, także Wstecz/Dalej; zmiana samego zapytania nie przesuwa widoku. Atlas zeruje właściwy panel przy przejściu do wyszukiwarki lub karty na desktopie. |
| `app/privacy/` | Serwis zgód, baner i polityka prywatności. Wycofanie zgody Google przeładowuje stronę, aby zatrzymać SDK i odświeżanie tokenów. |
| `app/layout/` | Wspólny nagłówek, stopka, nawigacja mobilna i menu globalne. `PortalMenu` otacza wspólny układ aplikacji standardową strukturą Drawer daisyUI (`drawer-toggle`, `drawer-content`, `drawer-side`, `drawer-overlay`) i współdzieli listę odnośników z Dropdown daisyUI na Popover API oraz CSS Anchor Positioning. Stan nagłówka i menu łączy `PortalMenuState`. Wspólny nagłówek jest przyklejony do góry; na desktopie zajmuje pełną szerokość nad mapą i panelami. Dropdown otwiera się pod hamburgerem i pomija odnośnik Miejsca, ponieważ wyszukiwarka jest dostępna w panelu. Na telefonie menu zachowuje Mapa/Miejsca; tło jest nieaktywne dzięki `inert`, przewijanie strony jest blokowane, a fokus wraca do hamburgera. Przejścia otwierania i zamykania pochodzą z daisyUI. |

Przepływ danych: Firestore `places-dev` → zweryfikowane publiczne projekcje → SSR karty lub API lekkiego katalogu → mapa i wyszukiwarka. SSR przekazuje szczegóły przez TransferState do hydratacji. Na trasach wewnętrznych szczegóły pobiera przeglądarka; brak miejsca oznacza 404, a błąd serwera 503. Dynamiczne odpowiedzi używają no-store i dev noindex. Statyczne strony pozostają prerenderowane.

Atlas przekazuje mapie pełny katalog miejsc, a panelowi wyszukiwania wynik filtrowania nazwy, dowolnego tagu i braku lokalizacji. Opcje filtra obejmują wszystkie tagi katalogu, także dodatkowe. Mapa tworzy znaczniki dla miejsc ze współrzędnymi i wyróżnia wybrane miejsce niezależnie od filtrów listy.

Publiczne API i karty są dostępne niezależnie od zgody Google.

## Architektura backendu

Kreator przechowuje wspólne szkice w `placeDrafts` w `places-dev`, oddzielnie od publicznych `places`. Funkcje callable wymagają App Check, Google Auth i roli administratora. Lokalny serwer `creator:local` nasłuchuje wyłącznie na 127.0.0.1:5002, przyjmuje tylko pochodzenie `http://localhost:4200` lub `http://localhost:4300` i weryfikuje token Firebase Auth i rolę administratora oraz korzysta z rzeczywistej bazy dev bez App Check, zgodnie z wyjątkiem SECURITY. Lista łączy rekordy po identyfikatorze, a usunięcie szkicu transakcyjnie wyklucza istniejące miejsce. Zapis całego szkicu jest walidowany, kolejka zapisów działa w otwartej karcie przeglądarki, a ostatni zapis wygrywa również między administratorami. Wdrożone konto API nie ma jeszcze przyznanych uprawnień potrzebnych nowym operacjom; przed wdrożeniem wymagane jest osobne sprawdzenie IAM.

Pola merytoryczne szkicu są opcjonalnymi odpowiednikami pól miejsca, w tym wewnątrz wzmianek i materiałów. Odczyt dopuszcza niekompletne dane i sprawdza wyłącznie strukturę, typy oraz limity zasobów; pełna walidacja miejsca należy do przyszłej publikacji. [Schemat i limity szkicu](agent-context/reference/place-schema.md#szkic-kreatora).

| Obszar | Odpowiedzialność |
| --- | --- |
| `functions/src/public-places.mjs`, `public-web.mjs` | Jawne, walidowane projekcje publiczne; dynamiczny katalog, karta, sitemap i SSR. |
| `functions/src/index.mjs` | Inicjalizuje Admin SDK i bazę `places-dev`, eksportuje callable API `placesDevRead` w regionie `europe-central2`. Konfiguruje App Check, CORS, konto usługi i limity zasobów. |
| `functions/src/service.mjs` | Realizuje odczyt publicznych pozycji i mapowanie danych Firestore na odpowiedź API. |
| `functions/src/validation.mjs` | Udostępnia walidację wejścia i katalogu oraz wspólny format błędów walidacji. |
| `functions/src/contracts/places.mjs` | Schematy Zod współdzielone przez backend, frontend i skrypty publikacji; obejmują katalog, żądania i odpowiedzi. |
| `functions/test/` | Testy logiki, kontraktów i walidacji oraz testy API i reguł w emulatorach. |
| `firestore.rules`, `storage.rules`, `firestore.indexes.json` | Kontrola bezpośredniego dostępu klientów i konfiguracja indeksów. Operacje serwerowe działają przez Admin SDK i uprawnienia IAM. |
| `firebase.backend.dev.json`, `infra/iam.dev.json` | Docelowe zasoby backendu dev i uprawnienia kont usług. |

`placesDevRead`: App Check → walidacja listy identyfikatorów → odczyt opublikowanych dokumentów `places` → odpowiedź z lokalizacją i czasem aktualizacji. Nie wymaga zalogowanego użytkownika.

Kreator publikuje zapisany, zwalidowany szkic, przywraca opublikowane dane i wycofuje miejsce przez zmianę flagi publikacji. Transakcje sprawdzają stan oraz kolizję sluga; publikacja wymaga zgodności z przedstawionym szkicem. Wycofanie zachowuje szkic i publiczne pliki. Lokalny odbiór używa bazy dev; wdrożony backend wymaga osobnej aktualizacji IAM i wdrożenia.


### Agent kreatora

Pole wiadomości jest zadokowane na dole panelu AI, a historia przewija się do najnowszej treści. Enter wysyła wiadomość, a Shift+Enter dodaje nową linię. Przyjęcie wiadomości do wysłania czyści pole. W trakcie odpowiedzi AI lub wczytywania źródła pole pozostaje edytowalne, a wysyłanie jest wstrzymane. Po błędzie poprzednia wiadomość wraca do pustego pola albo zostaje w historii jako nieukończona próba, jeśli administrator już wpisuje kolejną. Fragmenty odpowiedzi pojawiają się w tym samym dymku, w którym po zakończeniu wyświetla się odpowiedź sformatowana przez Marked. Kod wyświetla surowy HTML jako tekst i pomija osadzanie obrazów, a wynik przechodzi standardową sanitację Angulara.

`placesDevCreatorAi` to funkcja callable ze strumieniowaniem zdarzeń. Używa Genkit i `@genkit-ai/google-genai` z modelem Gemini 4 Hydrogen na globalnym adresie Google Cloud. Lokalnie używa tożsamości operatora. Po wdrożeniu konto API dev wymaga osobnego uprawnienia do wywołania modelu (`aiplatform.endpoints.predict`) oraz właściwego dostępu do bazy dev. Funkcja stosuje kontrolę Auth, roli administratora i App Check. Loopback zachowuje lokalny wyjątek SECURITY.

Model rozmowy, analizy źródeł i wyszukiwania wybiera `CREATOR_MODEL_ID` w [creator-ai-models.mjs](functions/src/creator-ai-models.mjs). Aby wypróbować inny model, dopisz jego identyfikator i globalne stawki za milion tokenów w USD, a następnie ustaw ten identyfikator w `CREATOR_MODEL_ID` i uruchom ponownie backend. Gemini 4 Hydrogen używa poziomu rozumowania `LOW`, aby zmieścić odpowiedzi pomocnicze w istniejących limitach tokenów. API przekazuje szacunki w USD, a panel pokazuje koszt analiz oraz łączne koszty odpowiedzi i rozmowy w PLN po stałym kursie 4 zł za 1 USD. Kwoty są zaokrąglane do dwóch miejsc po przecinku przy wyświetlaniu.

Genkit 1.44 obsługuje rozmowę przez `defineCustomAgent`. Jeden agent jest tworzony na proces, a backend odtwarza stan Genkit z Firestore przed każdą turą. Kolekcja `creatorAiConversations` w `places-dev` zawiera po jednym prywatnym dokumencie na parę zweryfikowanego UID i ID szkicu. Dokument przechowuje ustrukturyzowany kontekst modelu oraz dane widoczne w panelu, w tym koszt, odczyt źródeł i potwierdzenie zapisu. Panel pobiera historię przy otwarciu i otrzymuje aktualną historię po zakończeniu tury. API odczytu i czyszczenia stosuje tę samą autoryzację co pozostałe operacje kreatora. Bezpośredni dostęp klienta jest zabroniony przez istniejące reguły.

Transakcja zajmuje rozmowę na czas tury. Równoległe wysłanie i czyszczenie są w tym czasie wstrzymane. Udana tura zapisuje historię i zwalnia blokadę, a nieudana zwalnia blokadę bez dopisywania tury. Po awarii procesu blokada wygasa po 150 sekundach. Dokument ma budżet 850 000 bajtów na zapisane tury. Po przekroczeniu budżetu backend usuwa najstarsze pełne tury. Jeśli pojedyncza tura nie mieści się przez wyniki narzędzi, backend zachowuje jej wiadomość i odpowiedź wraz z widocznymi danymi. Panel sygnalizuje ograniczenie historii. Czyszczenie usuwa dokument rozmowy bieżącego administratora. Usunięcie nieopublikowanego szkicu usuwa również wszystkie jego rozmowy.

Genkit zapisuje ustrukturyzowane wiadomości użytkownika, odpowiedzi i wyniki narzędzi. Backend przekazuje głównemu modelowi zapisaną historię wraz z wynikami narzędzi oraz bieżącą wiadomość. Własny handler sesji zachowuje zasady anulowania i wyceny. Pętlę wywołań modelu i narzędzi prowadzi `ai.generateStream`. Fragmenty tekstu, postęp i zapisy szkicu przechodzą przez Firebase Callable. Agent umieszcza cytowania w swojej odpowiedzi Markdown. Czat zachowuje końcowy tekst modelu z limitem 65 536 znaków. Limit wiadomości użytkownika i propozycji wynosi 6000 znaków. Błędne argumenty narzędzia zapisu wracają do modelu jako wynik narzędzia. Poprawne wywołanie wykonuje operację i przesyła potwierdzony szkic do klienta. Zapisy w jednej turze są wykonywane kolejno, a funkcja pośrednicząca przy każdym wywołaniu modelu zbiera zużycie tokenów i obsługuje ponowienie błędnego JSON-u.

Prompty i opisy narzędzi kreatora znajdują się w katalogu [creator-prompts](functions/src/creator-prompts/README.md). Główny agent tworzy i edytuje miejsca oraz wybiera narzędzia na podstawie instrukcji systemowej, aktualnego szkicu i historii Genkit. Backend przekazuje modelowi flagę `isEmptyNewDraft` wyliczoną na początku tury. Agent może od razu wywołać `editDraft` dla pustego szkicu nowego miejsca. Dla pozostałych szkiców instrukcja modelu przewiduje opis zmian i zgodę w rozmowie. Model interpretuje także zgodę częściową, odmowę i prośbę o korektę. Narzędzie `editDraft` przyjmuje pola szkicu i po transakcji przesyła potwierdzony zapis do panelu. Model korzysta z wyników odczytu w rozmowie przy przygotowaniu wzmianki. Zapis szkicu jest niezależny od tego, kiedy wykonano odczyt. Transakcja AI sprawdza również stan szkicu z bieżącej tury, waliduje wynik i pozwala użyć wyłącznie materiałów należących do szkicu. Zapis ręczny zachowuje dotychczasową zasadę ostatniego zapisu.

Formularz i agent korzystają z tego samego katalogu tagów. Pole opisu zawiera treść historyczną dla czytelnika karty. Agent podsumowuje zmiany w czacie. Publikację wywołuje administrator. Pętlę Genkit może zakończyć anulowanie połączenia. Wdrożona funkcja ma limit czasu 100 sekund, a klient czatu czeka do 110 sekund. Kontrakty wiadomości oraz narzędzia zachowują własne limity zasobów. Szacunek obejmuje raportowane tokeny modelu. Po błędzie składni JSON zgłoszonym przez Gemini agent może raz ponowić krok modelu, a panel oznacza szacunek jako niepełny. Log błędu tury i ponowienia zawiera identyfikator szkicu oraz numer kroku modelu.

### Prywatne źródła kreatora

W fazie 1 strona `/kreator/zrodla` jest dostępna z listy kreatora i ze szkicu. Korzysta z `placesDevSourceLibrary`, `placesDevSourceLibraryUpload`, `placesDevSourceLibraryPreview` i `placesDevSourceLibraryRemove`, również przez lokalne API. API wymaga Firebase Auth, roli administratora i App Check poza udokumentowanym wyjątkiem lokalnym. Oryginały są zapisywane pod `private/source-library/{sourceId}/original` w buckecie dev, a metadane w `librarySources` w bazie `places-dev`. API zwraca podgląd po autoryzacji oraz weryfikacji rozmiaru i sumy pliku. Przeglądarka otwiera oryginał w osobnej karcie. Usuwanie po potwierdzeniu obejmuje prywatny plik i metadane w Bibliotece. Tabela tylko do odczytu korzysta z `sourceRegistry` i podkolekcji `sources`. W fazie 1 rejestr odczytuje istniejące wpisy, a jego automatyczne zasilanie przewidziano w kolejnej fazie. Wdrożenie wymaga sprawdzenia dostępu konta API do odczytu, listowania, zapisu i usuwania odpowiednich rekordów i prywatnych obiektów dev. [Plan faz](agent-context/reference/kreator-miejsc/plan-biblioteki-zrodel.md).

Panel pod historią rozmowy i nad polem wiadomości pokazuje listę źródeł, przesyłanie, błędy i ponawianie. Limit to 20 plików na miejsce. Backend przyjmuje PDF do 20 MiB i 500 stron oraz jednoramkowe JPEG, PNG i WebP do 8 MiB i 24 mln pikseli. Sprawdza rzeczywisty format i poprawność otwarcia. Lokalny parser żądania źródła uwzględnia narzut Base64. Operacje API sprawdzają administratora, dostępność szkicu i App Check poza wyjątkiem lokalnym.

Oryginały trafiają do `private/creator-sources/` w buckecie dev, a metadane i stan operacji do `creatorSourceSets` w bazie `places-dev`, pod ID miejsca. Ścieżki obiektów i sumy SHA-256 pozostają na serwerze. Reguły klienta odmawiają bezpośredniego odczytu i zapisu; publiczna projekcja miejsca korzysta z osobnego rekordu. Publikacja i przywrócenie wersji zachowują źródła. Usuwanie szkicu blokuje publikację oraz nowe uploady do chwili sprzątnięcia obiektów. Po błędzie można ponowić usuwanie. Operacje backendu używają przeznaczonego dla źródeł klienta Storage z ograniczonym czasem żądań. Lokalny operator potrzebuje odczytu, tworzenia i usuwania obiektów prywatnych oraz dostępu do dokumentów źródeł w bazie dev. Przed wdrożeniem trzeba zweryfikować odpowiadający dostęp konta API, zakres IAM i prywatność bucketa.

Narzędzia Genkit są związane z ID bieżącego szkicu. Agent może pobrać listę źródeł albo zlecić analizę wybranego PDF-u lub obrazu. Backend przekazuje oryginał bezpośrednio jako plik w osobnym wywołaniu Gemini. Główny agent dostaje krótkie wyniki z numerami stron albo problemami z odczytem. Numer strony jest liczony od początku PDF-u i sprawdzany względem długości dokumentu. Instrukcja modelu wskazuje, aby przy cytowaniu załącznika podać nazwę pliku i, dla PDF-u, numer strony. Kontrakty narzędzi przekazujemy do Genkit jako JSON Schema generowaną przez Zod 4.

W jednym odczycie można przeanalizować PDF do 30 stron lub pojedynczy obraz. Tura ma limit czterech prób i 60 stron lub obrazów łącznie. Limity analizy są sprawdzane przed pobraniem pliku ze Storage. PDF.js w wątku roboczym sprawdza otwieranie PDF-u i liczbę stron podczas przesyłania pliku.

Renderer pojedynczej strony PDF tworzy PNG z uwzględnieniem widocznego obszaru strony i obrotu oraz ogranicza wynik do 12 mln pikseli i 8192 px na bok. Worker ma limit 12 sekund, obsługuje anulowanie, a proces dopuszcza dwa równoczesne renderowania. Rasteryzacja korzysta z Canvas dostarczanego jako zależność opcjonalna PDF.js. `analyzeScanPage` przekazuje obraz strony do Gemini w celu wyznaczenia ramki. `generateScanImage` zapisuje w Storage całą stronę z opcjonalną ramką oraz miniaturę. `editDraft` dołącza przygotowany materiał do galerii i opcjonalnie do wzmianki. Backend przyjmuje identyfikatory wygenerowane dla bieżącego szkicu w tej samej turze. Agent stosuje te same reguły zgody co przy pozostałych edycjach. [Plan fazy 8](agent-context/reference/kreator-miejsc/plan-fazy-8.md).

Wywołania analizy układają stałe instrukcje i plik przed pytaniem, aby Vertex AI mógł wykorzystać automatyczny cache. Szacunek odpowiedzi obejmuje wywołania analizy i rabat dla raportowanych tokenów z cache według standardowej stawki globalnej. W szczegółach odczytu każda wykonana analiza pokazuje czas wywołania Gemini, liczbę tokenów wejściowych i tokenów z cache oraz szacowany koszt, jeśli są dostępne. Diagnostyka serwera zapisuje identyfikator szkicu, te liczby, wynik i liczbę stron. W logach pomija treść, nazwy plików i ścieżki. [Cache Vertex AI](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/context-cache/context-cache-overview). Porównanie z ekstrakcją PDF.js i OCR oraz ocenę jawnego cache zaplanowano w [fazie 11](agent-context/reference/kreator-miejsc/podzial-zadan.md#11-przegląd-architektury-kosztu-i-skuteczności-agenta).

Ocena zależności przed wdrożeniem pozostaje otwarta. Audyt Genkit 1.44.0 wykazał m.in. ostrzeżenia dla pośrednich Zod 3 i OpenTelemetry. Aplikacja waliduje wejście publicznego API przez Zod 4, ogranicza rozmiar odpowiedzi i danych przetwarzanych przez pojedyncze narzędzia oraz pozostawia telemetrię wyłączoną w wdrożonej funkcji. Te ograniczenia nie zastępują oceny pośrednich zależności wymaganej przez SECURITY.

Wyłącznie lokalnie opcja `--genkit-metrics` eksportuje do Google Cloud Monitoring metryki Genkit z projektu dev. Używa tożsamości operatora z Firebase CLI lub ADC. Eksporter śladów i transport Cloud Logging są wyłączone, a bufor śladów potrzebnych do obliczania metryk jest opróżniany po każdej partii. Automatyczna instrumentacja i propagacja nagłówków są wyłączone, więc lokalny serwer nie używa propagatora Jaeger zgłoszonego przez audyt. Konto operatora wymaga dostępu do zapisu metryk.

### Linki w rozmowie z agentem

Agent może odczytać publiczne linki HTTPS z wiadomości administratora dostępnych w kontekście rozmowy. Backend udostępnia do ośmiu adresów z rozmowy oraz bieżące wyniki wyszukiwania, odrzuca poświadczenia, adresy lokalne i typowe parametry autoryzacyjne oraz wykonuje do czterech prób odczytu linków na turę. Adresy stron i publicznych PDF-ów przekazuje pojedynczo z pytaniem do Gemini URL Context przez Interactions API. Do dalszej analizy przyjmuje wyniki tylko po potwierdzeniu pobrania wskazanego adresu przez usługę.

Odczyt rekordu katalogowego obejmuje zawartość zwróconą dla tego adresu. Wywołanie wykorzystuje tożsamość wdrożonej funkcji lub lokalnego operatora.

Treść dokumentu dociera do pętli edycji jako ograniczone wyniki analizy. Gemini zwraca je według wspólnego schematu wyników źródłowych. Instrukcja modelu wskazuje, aby oprzeć wzmiankę na odczytanym fragmencie i użyć adresu zwróconego przez narzędzie. Numer strony PDF-u jest opcjonalny i pochodzi z odpowiedzi modelu. Szacunek pokazuje koszt odczytu w szczegółach, koszcie odpowiedzi i sumie rozmowy. Tokeny treści z URL Context wchodzą do szacunku według stawki wejściowej. Linki nie tworzą plików w Storage ani wpisów w rejestrze prywatnych źródeł.

### Wyszukiwanie w internecie

Domyślnie wyłączony checkbox „Szukaj w internecie” działa w obrębie otwartego czatu. Backend udostępnia narzędzie Google Search wyłącznie przy `webSearch: true` w bieżącym żądaniu. Narzędzie może wywołać model wyszukujący do trzech razy na turę. Przekazuje maksymalnie 400 znaków bieżącej wiadomości po usunięciu URL-i, do trzech wcześniejszych publicznych tematów po maksymalnie 200 znaków oraz domeny wyodrębnione z linków do stron głównych. Agent może zawęzić kolejne wyszukiwanie do dosłownego fragmentu jednego z tych tematów. Szkic, prywatne załączniki i poprzednie odpowiedzi pozostają poza wywołaniem wyszukiwania. Domyślne miasto i okres badań są opisane w instrukcji modelu.

Narzędzie zwraca maksymalnie osiem kandydatów z metadanych Google na wywołanie. Agent ocenia ich trafność, przestrzega zakresu wskazanego przez użytkownika i sam wybiera cytowania. Dla przekierowań z ustalonej domeny i ścieżki Google backend odczytuje nagłówek `Location` z limitem trzech sekund bez podążania za przekierowaniem. Zwalidowane bezpośrednie adresy HTTPS są dostępne do odczytu w tej samej turze, a najnowsze wyniki pozostają dostępne przy kontynuacji przez historię Genkit. Agent korzysta z dokładnego URL-u, rozróżnia katalog od treści publikacji i traktuje wyniki jako niezaufane dane. Google Search uruchamia osobnym wywołaniem narzędzia. Szacunek obejmuje dodatkowe wywołania modelu. Panel dolicza wszystkie zgłoszone zapytania do kosztu odpowiedzi i rozmowy według stawki po wyczerpaniu wspólnego miesięcznego limitu. Brak danych o liczbie zapytań oznacza niepełny szacunek. Bezpośredni odczyt podanych linków jest dostępny niezależnie od checkboxa. [Cennik Google Cloud](https://cloud.google.com/model-garden/pricing).

## Schemat miejsca

Aktualny kontrakt katalogu, publicznej projekcji i prywatnego warsztatu oraz przykład rekordu opisuje [schemat miejsca](agent-context/reference/place-schema.md). Źródłem prawdy są schematy w kodzie.

Miejsce ma niezależną galerię `materials`; wzmianki odwołują się do niej przez `materialIds`. Galeria pokazuje wszystkie materiały; PhotoSwipe używa wymiarów obrazu. Pola praw nie blokują dodawania lub wyświetlania. Prywatny warsztat i dawny skill badawczy nie są częścią nowego przepływu aplikacji; ich integracja wymaga późniejszych prac. Nowy skill `rybnik-create-place` przygotowuje samodzielnie pakiet aktualnego kontraktu. Dokumentację źródeł, datowania i praw zachowuje w `review.md` przy lokalnym pakiecie `.local/place-drafts/ID/`; nie korzysta z warsztatu, jego rejestrów ani synchronizacji. Skany przygotowuje jako pełne strony z mechanicznie wrysowanymi ramkami fragmentów, również w miniaturach. Czysty oryginał, współrzędne i sumy zachowuje prywatnie; publiczny `sourceUrl` wskazuje źródło i stronę PDF. To zwykłe obrazy aktualnego kontraktu, bez osobnej warstwy w galerii.

Wspólne API i renderer SSR wdrażamy z tego samego builda. Nie utrzymujemy zgodności ze starym kontraktem.

## Katalog lokalny `.local/`

To generowany, ignorowany przez Git katalog danych roboczych. `places:snapshot` zapisuje tu punkt odniesienia dla eksportu warsztatu i narzędzi operatora; build i wdrożenie aplikacji z niego nie korzystają. `prepare-hosting.mjs` zapisuje lokalną konfigurację Hosting. Lokalne notatki i skrypty agenta trafiają do osobnego `agent-context/.local/`.

## Uruchomienie, publikacja i weryfikacja

Wymagany Node zgodny z `.nvmrc` (22.23.2) oraz npm 12.0.2.

```sh
npm ci
npm ci --prefix functions
npm start
npm run build
npm run emulate
```

Do lokalnego odbioru kreatora używamy `http://localhost:4300/kreator`. W jednym terminalu uruchom `npm run creator:local -- --firebase-cli`, a w drugim `npm start -- --host localhost --port 4300`. Wymagane jest logowanie Google z rolą administratora w przeglądarce oraz wcześniejsze logowanie Firebase CLI i uprawnienia operatora do odczytu i zapisu bazy `places-dev`. Dla panelu AI tożsamość operatora musi mieć także dostęp do Gemini w projekcie `historyczny-rybnik`. Alternatywnie uruchomienie bez `--firebase-cli` używa ADC. Zapis zmienia rzeczywiste współdzielone dane dev. Lokalny serwer działa na loopback.

Lokalny serwer Angulara przekazuje żądania `/api/public-places` i `/api/public-places/**` do publicznego API integracyjnego dev przez `proxy.conf.json`. Dzięki temu mapa i karty korzystają z aktualnych opublikowanych miejsc; po zmianie konfiguracji proxy należy ponownie uruchomić `npm start`.

Build generuje statyczne strony informacyjne w `dist/historyczny-rybnik/browser` i serwer Angulara w `functions/ssr`. Nie wymaga kopii danych miejsc ani połączenia z Firestore; rekordy aplikacji pochodzą z publicznego API w runtime, a SSR karty pobiera aktualną projekcję z bazy. Build sprawdza obecność serwera SSR, ale nie renderuje fikcyjnej karty. `data/places.fixture.json` jest używany tylko w testach. `npm run build` sprawdza też prerender strony głównej, 404 i blokadę indeksowania preview. Fonty Lora i Source Sans 3 (również latin-ext z polskimi znakami) są bundlowane lokalnie z pakietów Fontsource; ich licencje znajdują się w `public/fonts`.

## Środowiska i publikacja

| Środowisko | Adres | Witryna Hosting | Polecenie |
| --- | --- | --- | --- |
| Dev — integracja | https://historyczny-rybnik-dev.web.app/ | `historyczny-rybnik-dev` | `npm run deploy:dev` |
| Produkcja — wydania | https://historyczny.rybnik.pl/ | `historyczny-rybnik` | `npm run deploy:prod` (obecnie blokowane) |

Dev jest osobną witryną Hosting ze swoim kanałem live, dlatego nie wygasa i ma stały adres. Konfiguracja `firebase.dev.json` wskazuje dev, a `firebase.json` produkcję. `deploy:dev` buduje aplikację bez pobierania danych miejsc; SSR i API czytają bieżące rekordy z Firestore w runtime. Backend dev: `npm run deploy:backend:dev`. Nie konfigurujemy automatycznych deploymentów CI ani poświadczeń w repo.

Skrypt wdrożenia wiąże Hosting ze zbudowaną funkcją SSR przy użyciu pinTag: integracyjny dev używa `placesDevWeb`, sloty `placesDevWeb1`, `placesDevWeb2`, `placesDevWeb3`. Publiczne API i sitemapę obsługuje wspólna funkcja `placesDevWeb`. Każda funkcja korzysta z tej samej bazy dev. Stan faktycznych migracji slotów opisuje dokument środowisk.

Ustalenie z 5 listopada 2026: bieżące prace publikujemy na dev. Skrypt `deploy:prod` obecnie przerywa pracę bez publikacji, dopóki faza 5 nie przygotuje backendu, domeny i indeksowania produkcji. Produkcję publikujemy na wyraźne zlecenie wydania; dodanie polecenia nie oznacza publikacji obecnego szkieletu. Indeksowanie produkcji włączamy w fazie 5; obecny build ma noindex. Logowanie CLI: `npx firebase login`.

Obie witryny należą do `historyczny-rybnik`. Właściciel wybrał wspólne Auth i billing oraz oddzielną bazę, bucket, funkcje i konta usług dev. Szczegóły izolacji i poleceń: [faza 3](agent-context/reference/mvp-1/faza-3-infrastruktura.md).

### Tymczasowe preview

```sh
npx firebase login
npm run preview
```

Polecenie buduje aplikację i publikuje wyłącznie kanał `faza-1` w projekcie `historyczny-rybnik`, ważny 30 dni. Używa lokalnego logowania Firebase CLI; poświadczenia nie trafiają do repozytorium. Nie publikuje kanału live. Konfiguracje nie zawierają fallbacku SPA: nieznane URL-e zwracają HTTP 404 z własnym `404.html`. Preview blokuje indeksowanie przez meta robots, robots.txt i nagłówek X-Robots-Tag. Przed produkcją w fazie 5 potrzebna będzie osobna konfiguracja indeksowania.

CI wykonuje `npm ci`, build i zapisuje artefakt Hosting. Nie ma uprawnień do deploymentu. CI uruchamia także walidację oraz testy API/reguł w emulatorach. Offline build korzysta wyłącznie z fikcyjnego data/places.fixture.json, bez poświadczeń chmurowych.

[Zapis odbioru fazy 1](agent-context/reference/mvp-1/odbior-fazy-1.md).

Szczegóły: [środowiska dev i produkcja](agent-context/reference/mvp-1/srodowiska.md).

## Testy i utrzymanie

`npm test` sprawdza mapę, kontrakty, prywatność i backend; odłączony warsztat wymaga osobnego dostosowania. `npm run test:emulator` weryfikuje API i reguły w emulatorach Firestore/Storage. Przy zmianach georeferencji uruchamiamy testy opisane w [scripts/maps/README.md](scripts/maps/README.md).

Szczegóły zgód i ich odbioru: [cookie-consent.md](agent-context/reference/mvp-1/cookie-consent.md). Aktualizujemy ten dokument razem ze zmianami technologii, mechanizmów, struktury i procedur. Sama dokumentacja nie wymaga deploymentu.

### Środowiska równoległych zadań

Trzy witryny `historyczny-rybnik-dev-1`, `-2`, `-3` mają osobne konfiguracje `firebase.dev-N.json` i polecenia `deploy:dev-N`. Współdzielą istniejący backend dev; domeny dopuszczono w CORS, Auth i App Check. Atomowe blokady `env-lock/dev-N` oraz pole Środowisko w Projects określają rezerwacje. Pełny proces: [środowiska](agent-context/reference/mvp-1/srodowiska.md). Stały dev służy integracji.

Rola administratora: custom claim `admin: true` w Firebase Auth. Rejestracja i przeglądanie są publiczne; kreator wymaga Google Auth i roli admina, a wdrożone API także App Check. Rola dociera do klienta przy wydaniu nowego tokenu, np. po ponownym logowaniu. Odebranie roli nie unieważnia już wydanego tokenu (ważnego do około godziny).

## Dane dev i warsztat

Przed podmianą katalogu wykonuje się pełną kopię Firestore i powiązanych plików z manifestem w ignorowanym lokalnym folderze. Baza pozostaje źródłem danych SSR i API. Dotychczasowy importer jest przestarzały i nie obsługuje nowego schematu. Prywatny warsztat zachowano bez zmian, ale jego integracja z nowym kontraktem nie jest dostępna.

`places:import-one` (`scripts/places/import-place.mjs`) obsługuje pojedynczy pełny rekord aktualnego kontraktu. Domyślny podgląd jest lokalny; zapis wymaga jawnego projektu dev, `--apply` i SHA-256 zatwierdzonego pakietu. Odczyt `--read=ID --output=PLIK` obejmuje również drafty. Impersonacja Firestore korzysta z istniejącego konta importera; upload z dotychczasowego mechanizmu operatora. Skrypt sprawdza kolizje slugów, konflikt `updatedAt`, zachowuje `createdAt`, nadaje czas zapisu, zapisuje lokalną kopię poprzedniego rekordu i publikuje tylko zatwierdzone warianty obrazów. Ponowienie identycznej treści niczego nie zmienia. Nie modyfikuje pozostałych miejsc. Storage i Firestore nie są wspólną transakcją; nieudany import może pozostawić niepodłączone pliki. Skrypt nie weryfikuje praw ani treści historycznej i nie dekoduje obrazów w celu sprawdzenia wymiarów — robi to skill przed akceptacją.

Skill `rybnik-create-place` używa bieżącego agenta bez wymogu konkretnego modelu ani delegacji; dodatkowe znalezione źródła i końcowy pakiet wymagają akceptacji właściciela. Import do dev nie wymaga builda ani deploymentu. Właściciel sam sprawdza efekt w aplikacji. Szczegóły i ograniczenia: [procedura importu](.agents/skills/rybnik-create-place/references/import.md).

## Mapa

Aplikacja używa MapLibre GL JS 6.16.0: źródeł i warstw wektorowych, rastrowych oraz GeoJSON, znaczników HTML, kamery, kontrolek i zdarzeń mapy. Grupowanie wykorzystuje klastrowanie GeoJSON MapLibre; własna obsługa znaczników i animacji grup znajduje się w `src/app/atlas-map/group-markers.ts`, a rozstrzyganie nakładających się grup w `src/app/atlas-map/cluster-visibility.ts`.

Domyślna kamera i przycisk powrotu mapy używają wspólnego punktu na Rynku. Kontrolka atrybucji MapLibre zachowuje dane źródeł i domyślny responsywny tryb: na wąskiej mapie po przesunięciu zwija się do przycisku informacji.

### Materiały kreatora

Administrator przesyła JPEG, PNG lub WebP o rozmiarze do 8 MiB. Backend weryfikuje obraz, ogranicza liczbę pikseli, tworzy pełny WebP i miniaturę oraz zapisuje je w publicznej ścieżce bucketa dev; adres jest dostępny publicznie od uploadu. Metadane i powiązania są zapisywane w szkicu, a usunięcie materiału z formularza odłącza go od wzmianek bez usuwania plików. Sprzątanie nieużywanych obiektów wymaga osobnego zadania. Upload może pozostawić niepodłączone pliki po błędzie. Lokalny operator potrzebuje uprawnień do zapisu w buckecie; wdrożone konto API wymaga osobnej weryfikacji minimalnego IAM przed wdrożeniem.
