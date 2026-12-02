# functions

Backend Firebase Functions. `src/` zawiera API, obsługę usług i walidację; `test/` testy kontraktów, publicznych projekcji danych, walidacji, API i reguł. Własne zależności instalujemy przez `npm ci --prefix functions`. Konfigurację dev opisuje `agent-context/reference/mvp-1/faza-3-infrastruktura.md`.

`src/creator.mjs` obsługuje prywatne szkice przez callable API; `src/creator-local.mjs` jest osobnym serwerem wyłącznie lokalnym na loopback, z wyjątkiem od App Check opisanym w SECURITY; token Firebase Auth i rola administratora są weryfikowane. Łączy się z rzeczywistą bazą dev. Uruchomienie: `npm run creator:local -- --firebase-cli`.

API zapisuje cały szkic po walidacji, zachowując czas utworzenia i nadając czas aktualizacji; zapis nie zmienia opublikowanego miejsca. Kontrakt szkicu dopuszcza pominięcie wszystkich pól merytorycznych, także zagnieżdżonych, a ogranicza ich typy, rozmiar i dozwolone pola. Pełny kontrakt miejsca pozostaje wymaganiem publikacji. Szczegóły limitów: `agent-context/reference/place-schema.md`.

`npm run auth:admin -- show|grant|revoke UID [--apply] [--firebase-cli]` uruchamia `infra/admin-role.mjs`. Bez `--apply` grant/revoke to podgląd. Wymaga ADC lub lokalnego logowania Firebase CLI z uprawnieniem zarządzania Auth; zachowuje pozostałe custom claims. Auth i role są wspólne dla projektu. Zmiany ról wykonuje jeden operator naraz.

Publiczny kontrakt miejsca używa udokumentowanego zakresu, wzmianek oraz odrębnej galerii materiałów. Wzmianki wskazują materiały przez ID. Kreator publikuje zwalidowany szkic, przywraca dane publiczne i wycofuje miejsce transakcyjnie; pliki pozostają publiczne. Szczegóły: `agent-context/reference/place-schema.md`.

Upload materiału wymaga administratora oraz App Check we wdrożonej funkcji; lokalny backend zachowuje wyjątek SECURITY. Backend przyjmuje JPEG, PNG lub WebP do 8 MiB, dekoduje obraz, tworzy WebP i miniaturę, oblicza sumy i zapisuje obie wersje do publicznej ścieżki Storage. Pliki nie są usuwane przy odłączaniu od szkicu; sprzątanie pozostałości jest osobnym zadaniem. Lokalna tożsamość operatora wymaga zapisu do bucketa dev.

`src/creator-ai.mjs` obsługuje rozmowę z Gemini 3.5 Flash-Lite przez natywną pętlę Genkit. `src/creator-ai-conversations.mjs` obsługuje sesje i strumień tekstu w pamięci procesu; identyfikator rozmowy jest wiązany z administratorem i szkicem. Gemini wybiera narzędzia na podstawie instrukcji, aktualnego szkicu i pełnej historii bieżącej sesji Genkit. Backend przekazuje flagę pustego szkicu nowego miejsca. Model ustala zakres edycji i interpretuje odpowiedzi administratora w rozmowie zgodnie z instrukcją. Pojedyncze narzędzie `editDraft` wykonuje transakcyjny zapis szkicu. Lokalna funkcja używa tej samej tożsamości operatora co pozostałe operacje, z dodatkowym dostępem do modelu w projekcie dev. Agent aktualizuje tylko bieżący szkic i przesyła potwierdzone zapisy oraz szacunek kosztu. Funkcja callable zachowuje Auth, rolę administratora i App Check. Przed wdrożeniem zweryfikuj IAM i zakończ ocenę zależności opisaną w TECHNICAL.

Prywatne źródła agenta obsługuje `src/creator-source.mjs`: PDF do 20 MiB i 500 stron, JPEG, PNG lub WebP do 8 MiB, maksymalnie 20 plików na miejsce. Pliki są w prywatnej ścieżce bucketa dev, a metadane w `creatorSourceSets`. Usunięcie nowego szkicu sprząta pliki i metadane. Agent może przekazać wybrany oryginalny PDF lub obraz do Gemini i otrzymuje wyniki z numerami stron i informacją o problemach z odczytem. Backend raportuje zużycie, w tym tokeny odzyskane z automatycznego cache. Szczegóły limitów i dostępu znajdują się w TECHNICAL.

`src/creator-source-pdf.mjs` udostępnia sprawdzanie liczby stron i rasteryzację pojedynczej strony PDF w workerze. `src/creator-ai-scans.mjs` wyznacza ramkę i w osobnej analizie weryfikuje zawartość wskazanego obszaru. Do generowania skanu z ramką lub przycięcia używa identyfikatora potwierdzonego obrazu z tej samej tury. `editDraft` wiąże gotowy materiał ze szkicem i opcjonalnie ze wzmianką.

Opcjonalne polecenie `npm run creator:local -- --firebase-cli --genkit-metrics` eksportuje metryki Genkit do Google Cloud Monitoring. Wymaga dostępu operatora do zapisu metryk. Logi i ślady nie są eksportowane.

Do lokalnego porównania jakości odczytu użyj `npm run creator:local -- --firebase-cli --source-model=gemini-3.5-flash`. Opcja zmienia model analizy dokumentów i obrazów, w tym wyszukiwanie i weryfikację ramki. Rozmowa i odczyt przez URL Context używają Gemini 3.5 Flash-Lite. Szacunkowy koszt odpowiedzi sumuje stawki modeli użytych w danej turze.

`src/creator-ai-links.mjs` odczytuje publiczne strony i PDF-y z linków HTTPS w rozmowie przez Gemini URL Context. Wynik źródłowy wymaga potwierdzonego odczytu, a tokeny odczytu są uwzględniane w szacunku odpowiedzi.

`src/creator-public-pdf.mjs` pobiera bajty publicznego PDF-u, sprawdza adres i DNS każdego połączenia, ogranicza rozmiar i czas pobierania oraz sprawdza nagłówek pliku. Wspólny czytnik udostępnia PDF z URL-a lub załącznik ze Storage narzędziom agenta. W jednej turze ten sam pobrany PDF służy do znalezienia strony, analizy położenia fragmentu oraz narysowania ramki lub przycięcia obrazu.

`src/creator-ai-search.mjs` opcjonalnie udostępnia Google Search w bieżącym żądaniu czatu. Agent może wykonać do trzech wyszukiwań na turę i zawęzić temat do fragmentu publicznej wiadomości. Narzędzie zwraca kandydatów i zwalidowane adresy wydawców oraz raportuje sumę zapytań. Znalezione adresy można odczytać w tej samej turze i przy kontynuacji rozmowy. Agent dobiera źródła i umieszcza cytowania w odpowiedzi.

[Prompty kreatora](src/creator-prompts/README.md) są w jednym katalogu i obejmują instrukcje rozmowy, kontekst projektu, wyszukiwanie, analizę źródeł oraz opisy narzędzi.
