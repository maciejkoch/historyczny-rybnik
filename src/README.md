# src

Kod Angulara, konfiguracja i style. `app/atlas/` zawiera panele, `app/atlas-map/` mapę, `app/places/` modele i klienty API, `app/privacy/` zgody i politykę prywatności. `app/layout/` udostępnia wspólny nagłówek, stopkę, mobilny toolbar oraz globalne menu z nawigacją i oddzielną sekcją prywatności. Współdzielone kontrakty danych są w `functions/src/contracts/`. Punkty wejścia obsługują przeglądarkę, strony prerenderowane i SSR kart miejsc.

`app/creator/` zawiera listę miejsc i stronę szkicu SPA z trzema panelami regulowanymi przeciąganiem. Guard routingu sprawdza dostęp administratora przed otwarciem i opuszcza kreator po wylogowaniu lub utracie roli; te same wymagania logowania obowiązują lokalnie. Formularz danych miejsca, wzmianek i lokalizacji używa Signal Forms i automatycznego zapisu całego szkicu; guard ostrzega o nieudanym zapisie przed nawigacją w aplikacji. Mapa lokalizacji korzysta ze wspólnej konfiguracji podkładu i planu historycznego. Materiały można przesyłać, edytować i wiązać ze wzmiankami; obrazy w sekcji materiałów otwierają galerię PhotoSwipe. Podgląd używa wspólnej karty miejsca i pozwala wybrać zapisany szkic lub wersję opublikowaną pobraną z publicznego API i zapamiętaną w edytorze. Lista filtruje wszystkie miejsca, szkice lub opublikowane; miejsce z nieopublikowanymi zmianami należy do obu ostatnich grup. Wiersze z ikoną głównego tagu otwierają edytor, a usuwanie szkicu jest dostępne w menu edytora. Nagłówek pokazuje stan publikacji i umożliwia publikację szkicu po walidacji i potwierdzeniu oraz przywracanie lub wycofywanie miejsca. Panel AI w kreatorze przesyła polecenia i kontekst otwartej rozmowy do chronionego API, synchronizuje zapisane zmiany z formularzem i podglądem oraz pokazuje szacowany koszt po każdej odpowiedzi. Pole wiadomości jest na dole panelu, a przewijana historia odróżnia wiadomości administratora od odpowiedzi AI renderowanych jako Markdown.

`app/shared/confirm-dialog/` udostępnia konfigurowalny dialog potwierdzenia na natywnym `<dialog>` i klasach daisyUI. Używa go usuwanie nowego szkicu.

`places/account.ts` obsługuje Google Auth i rolę admina. Nagłówek pokazuje konto obok hamburgera na desktopie; wspólne menu udostępnia sekcję konta i akcje logowania na obu urządzeniach. Edycja miejsca jest dostępna w kreatorze.

Mapa grupuje pobliskie miejsca przy oddaleniu, animuje zmianę grup, pokazuje liczbę miejsc i przybliża po wyborze grupy. `app/atlas-map/group-markers.ts` zarządza znacznikami i przejściami grup, a `cluster-visibility.ts` rozstrzyga nakładanie się wyników kafelków. Wybrane miejsce zachowuje osobny znacznik.

Panel miejsc filtruje nazwę, dowolny tag i brak lokalizacji wyłącznie na liście. Opcje filtra pochodzą ze wszystkich tagów miejsc, również dodatkowych. Mapa korzysta z pełnego katalogu miejsc, a wybrane miejsce zachowuje wyróżniony znacznik. Podczas pobierania danych z publicznego API pod nagłówkiem pokazuje szkielet zamiast filtrów i wyników; pojawia się on po 250 ms, aby nie migać przy szybkim odczycie.

`app/about/` zawiera publiczną stronę „O nas” pod `/o-nas`, z treścią SSG i odnośnikiem w menu globalnym.

Karta miejsca pokazuje tagi, zakres udokumentowany, wzmianki i galerię materiałów. Wspólny komponent `app/atlas/place-tag.ts` wyświetla tag na karcie oraz jako wybieralny filtr wyszukiwarki. Prywatny warsztat i jego przeglądarka są poza src i publicznym buildem.

Karta pokazuje zdjęcie główne i galerię niezależną od wzmianek; PhotoSwipe jest ładowany po wyborze zdjęcia. Etykiety lokalizacji używają kolorów znaczników i tekstowych nazw stanów.

`app/atlas/atlas.routes.ts` ładuje atlas jako osobny pakiet tras. Używa parametrycznej trasy kart i SSR ich HTML i współdzieloną instancję atlasu przy przejściach mapa/wyszukiwanie/miejsce; `AtlasReuse` identyfikuje te trasy przez data.atlas.

`app/places/public-places.ts` pobiera listę z publicznego API przy otwarciu i szczegóły przy nawigacji; SSR karty przekazuje dane do hydratacji. Baza jest jedynym źródłem danych miejsc aplikacji. `atlas-map/place-markers.ts` zawiera mapowanie pierwszego tagu na ikonę; symbole markerów i legendy współdzielą style globalne. Treści „Warstwy”/„Legenda” są współdzielone przez NgTemplateOutlet: desktop ma rozwijany panel z zakładkami, a mobile dwa przyciski — mały panel warstw bez zasłaniania mapy i osobny natywny dialog daisyUI z legendą. Nagłówek modalu pozostaje widoczny, przewija się wyłącznie treść; zamknięcie przywraca fokus na przycisk legendy. Znaczniki 32 px zawierają ikony 22 px i zachowują obszar dotyku 44 × 46 px.
