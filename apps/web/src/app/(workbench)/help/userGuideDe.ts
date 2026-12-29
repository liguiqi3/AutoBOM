// 德语版用户与工程师指南：章节 id 与中文版（helpContent 的 user-guide）、英文版（userGuideEn）一一对应，便于各种语言之间互相定位。
// 块类型、表格的列数与英文版相同，由 helpContent.test.ts 守住。这一份是按英文版逐句翻译后回写生成的：
// 改内容时先改中文版与英文版，再同步到这里。引号里写的是界面在这种语言下的叫法；账号安全那一节的表格里，括号中是英文叫法
import type { HelpPart } from './helpContent'

export const userGuideDe: HelpPart = {
  id: 'user-guide',
  title: 'Leitfaden für Benutzer und Ingenieure',
  description:
    'Für Benutzer im Alltag und Materialingenieure: Anmeldung, BOM-Konvertierung, Regelpflege und Verwaltung.',
  chapters: [
    {
      id: 'ug-start',
      title: '1. Erste Schritte',
      sections: [
        {
          id: 'ug-overview',
          title: '1.1 Plattformübersicht',
          blocks: [
            {
              type: 'para',
              text: 'AutoBOM ist eine Workbench für die Konvertierung von BOMs: Die Tabellen von Kunden-BOMs werden geparst und normalisiert, gegen Ihre Materialbibliothek zugeordnet, von Ingenieuren Zeile für Zeile geprüft und als konvertierte BOM exportiert. Jeder Schritt ist nachvollziehbar und wird auditiert. Der Sprachumschalter in der Kopfzeile öffnet sich per Klick auf den Namen der aktuellen Sprache und bietet die sechs Sprachen an; Workbench und Backoffice teilen sich diese Wahl, und Fehlermeldungen, dieser Leitfaden, die exportierten Dateien und die E-Mail mit dem Bestätigungscode folgen ihr. Das Design-Symbol am unteren Rand der Seitenleiste (eine Sonne bei hell, ein Mond bei dunkel) wechselt bei jedem Klick zwischen hell und dunkel; ohne gespeicherte Wahl folgt es dem System, was ein kleiner Punkt unten rechts am Symbol anzeigt; nach einer manuellen Wahl kehrt Umschalt + Klick auf das Symbol zum Folgen des Systems zurück. Die Wahl wird in Ihrem Browser gespeichert.',
            },
            {
              type: 'table',
              head: ['Bereich', 'Was er löst', 'Wo'],
              rows: [
                [
                  'BOM-Konvertierung',
                  'Hochladen → Parsen → Zuordnen → Manuelle Prüfung → Export',
                  'Workbench / BOM-Konvertierung',
                ],
                [
                  'Projekte und Kunden',
                  'BOMs eines Kunden nach Projekt (Modell) gruppieren; die Präferenzen jedes Kunden pflegen (bevorzugte Exportvorlage, bevorzugtes Zuordnungsprofil, Ersatzmaterial-Strategie, Prüfungsfrist, bevorzugte Marken, Vier-Augen-Freigabe)',
                  'Workbench / Projekte',
                ],
                [
                  'Prüfwarteschlange',
                  'Manuelle Prüfung nach Priorität und Fälligkeitsdatum abarbeiten: triagieren, übernehmen, zuweisen',
                  'Workbench / Prüfwarteschlange',
                ],
                [
                  'Benachrichtigungen und Erinnerungen',
                  'Zuweisung, Abgabe, bald fällig und überfällig, dazu Kommentare, Vier-Augen-Freigabe, Materialänderungsanträge, abgeschlossene Konvertierung, Ergebnisse der automatischen Synchronisierung und Kontingent-Erinnerungen zur API — jeder Eintrag verweist auf seinen Datensatz',
                  'Glocke im Seitenkopf / Benachrichtigungen',
                ],
                [
                  'Prüf-Workbench',
                  'Eine BOM komplett per Tastatur Zeile für Zeile abarbeiten; eine Entscheidung auf markierte Zeilen anwenden und einen Stapel rückgängig machen',
                  '„Öffnen“ in der Prüfwarteschlange / BOM-Detailseite',
                ],
                [
                  'Angebote',
                  'Aus einer zugeordneten BOM ein Angebot machen: Kosten, Aufschlag, Steuer, Marge und Einsparpotenzial; Angebote stapelweise erstellen, als Excel und als Kunden-PDF exportieren, zwei Preisberechnungen zeilenweise vergleichen',
                  'Workbench / Angebote',
                ],
                [
                  'Lieferung und Berichte',
                  'Lieferpakete erzeugen, die im Lieferregister festgehalten werden; Betriebs-, Qualitäts- und Prüferberichte, versendet nach Zeitplan',
                  'Workbench / Berichte und Lieferregister',
                ],
                [
                  'Synchronisierung mit externen Systemen',
                  'Konvertierungsergebnisse an Odoo / Jira / Confluence oder per Webhook an eigene Systeme übermitteln; nach Abschluss der Konvertierung automatisch synchronisieren',
                  'Synchronisierungsleiste auf der BOM-Detailseite / Integrationsbereich im Backoffice',
                ],
                [
                  'Daten nachschlagen',
                  'Materialien finden und Zuordnungsläufe einsehen',
                  'Workbench / Materialsuche, Zuordnungsläufe',
                ],
                [
                  'Materialpflege',
                  'Liste fehlender Felder, Zusammenführen von Duplikaten, Kategorievorlagen und Hersteller, Einreichen und Entscheiden von Materialänderungsanträgen',
                  'Workbench / Materialsuche → Materialpflege und Kategorien',
                ],
                [
                  'Regelzentrum',
                  'Wahrheitstabellen je Kunde, Regex-Operatoren und Regelversionen',
                  'Seitenleiste / Regeln',
                ],
                [
                  'Offene API',
                  'BOMs aus einem Programm heraus mit einem API-Schlüssel hochladen und Ergebnisse abrufen: Bereiche, Ratenbegrenzung, Tageskontingent und Idempotenz; Python-/Node-SDKs',
                  'Dokumentation / Nutzungsspezifikation der offenen API',
                ],
                [
                  'Kontosicherheit',
                  'Zweistufige Verifizierung, Benachrichtigungssprache, Sitzungen abmelden, Single Sign-On, meine API-Nutzung',
                  'Kontomenü im Seitenkopf / Kontosicherheit',
                ],
                [
                  'Verwaltung',
                  'Importaufträge, Benutzer, Rollen, Audit-Logs, der Integrationsbereich, Systemeinstellungen, die Betriebsüberwachung und die Datenpflege',
                  'Seitenleiste / Verwaltung',
                ],
              ],
            },
            {
              type: 'para',
              text: 'Die Übersichtsseite stellt die Arbeit an den Anfang: Die Prüfliste führt jede BOM auf, die noch Zeilen enthält, die auf die Prüfung warten, sortiert nach Anzahl. „Prüfen“ öffnet die BOM gefiltert auf die offenen Zeilen.',
            },
            {
              type: 'para',
              text: 'Auf allen Seiten des Arbeitsbereichs (Listenansichten, Detailseiten, Prüf-Workbench, Berichte und andere) ziehen Sie die rechte Kante einer Kopfzelle, um die Breite dieser Spalte zu ändern (lange Inhalte werden nicht mehr abgeschnitten); ein Doppelklick auf die Kante stellt die Standardbreiten der Tabelle wieder her. Die eingestellten Breiten bleiben im Browser gespeichert und gelten beim nächsten Öffnen derselben Tabelle. Auf schmalen Bildschirmen ausgeblendete Spalten zählen nicht mit; was Sie auf schmalen und auf breiten Bildschirmen ziehen, wird getrennt gespeichert. Nicht unterstützt: Tabellen mit verbundenen Kopfzellen; Tabellen, deren Spalten mit den Daten wechseln (die Vorschau einer Exportvorlage, die Inhaltstabellen des Hilfezentrums, die kleinen Tabellen des Tabs „Zusammenfassung“ eines Angebots); und die im Tab „Duplikate“ der Materialpflege gruppenweise gezeichneten Tabellen. Die Tabellen auf den Seiten, die die Anwendung selbst im Adminbereich ergänzt (Betriebsüberwachung, Integrationsbereich, Datenpflege, Benchmarks und Regelqualität, die Details eines Importauftrags, der Änderungsvergleich eines Audit-Logs, die Testläufe der Regex-Operatoren), unterstützen das ebenfalls; die mit dem Adminbereich mitgelieferten Listen und Dokumentseiten nicht. Die Tabelle „Systemdiagnose“ der Betriebsüberwachung hat keine Kopfzeile und wird nicht unterstützt.',
            },
          ],
        },
        {
          id: 'ug-quickstart',
          title: '1.2 Schnellstart (die erste Konvertierung in fünf Schritten)',
          blocks: [
            {
              type: 'para',
              text: 'Ein neuer Benutzer schafft die erste Konvertierung in etwa zehn Minuten:',
            },
            {
              type: 'steps',
              items: [
                'Melden Sie sich mit dem Konto an, das Ihr Administrator bereitgestellt hat (Passwort oder SMS-Code). Der Seitenkopf zeigt, wer angemeldet ist; an einem gemeinsam genutzten Computer klicken Sie nach Abschluss auf „Abmelden“ — die Sitzung wird auf dem Server widerrufen.',
                'Öffnen Sie die „BOM-Konvertierung“: Wählen Sie den Kunden, wählen Sie eine .xlsx/.xlsm-Datei, wahlweise ein Importprofil, und senden Sie dann ab.',
                'Nachdem der Auftrag erstellt ist, folgen Sie „Auftragsdetail ansehen“, bis der Status Abgeschlossen lautet.',
                'Öffnen Sie die BOM-Detailseite und wechseln Sie auf die Registerkarte „Kandidaten“, um Kandidaten Zeile für Zeile zu bestätigen. Über die Prüfliste auf der Übersichtsseite springen Sie direkt zu den offenen Zeilen.',
                'Klicken Sie auf „Export erzeugen“ und danach auf „Ergebnis herunterladen“, um die konvertierte BOM-Datei zu erhalten.',
              ],
            },
            {
              type: 'para',
              text: 'Kein Konto und keine BOM zur Hand: In einer Bereitstellung mit der Online-Demo zeigt die Seite „Online-Demo“ auf der öffentlichen Website das öffentliche Testkonto und sein Passwort, und nach der Anmeldung sind die Demodaten bereits vorbereitet. Um ohne eigene Datei hochzuladen, wählen Sie unter „Beispieldatei ausprobieren“ auf der Seite BOM-Konvertierung eines der von dieser Bereitstellung bereitgestellten Beispiele aus, klicken Sie auf „Verwenden“, wählen Sie den Kunden und senden Sie ab. Alles danach ist genau wie bei einem manuellen Upload (siehe 2.1).',
            },
            {
              type: 'note',
              text: 'Normale Benutzer sehen nur BOMs innerhalb ihres Kundenbereichs. Fehlt ein Auftrag, bitten Sie einen Administrator, den Kundenbereich des Kontos zu prüfen.',
            },
          ],
        },
        {
          id: 'ug-account',
          title: '1.3 Konten, Rollen und Kundenbereich',
          blocks: [
            {
              type: 'table',
              head: ['Rolle', 'Darf tun', 'Darf nicht sehen oder tun'],
              rows: [
                [
                  'Systemadministrator',
                  'Alles: Benutzer, Rollen, Veröffentlichen von Regelversionen, Integrationen und API-Schlüssel, Datenpflege',
                  '—',
                ],
                [
                  'Materialingenieur',
                  'BOM-Konvertierung, Regeln (Wahrheitstabellen, Operatoren), Importaufträge, Materialpflege, Datenpflege',
                  'Verwaltung von Benutzern und Rollen, Veröffentlichen von Regelversionen',
                ],
                [
                  'Benutzer',
                  'BOMs innerhalb der zugewiesenen Kunden hochladen, prüfen und exportieren; Projekte und Berichte; eigene Regex-Regeln; eigene Materialbibliotheken',
                  'Angebote, Wahrheitstabellen und Regelversionen, Preise, Verwaltung',
                ],
                [
                  'Schreibgeschützter Auditor',
                  'Alles schreibgeschützt ansehen (einschließlich Audit-Logs und Angebote)',
                  'Jede Änderung',
                ],
              ],
            },
            {
              type: 'para',
              text: 'Es gibt drei Wege, sich anzumelden: mit einem Passwort; mit Telefonnummer und SMS-Code (die Telefonnummer muss von einem Administrator registriert sein; bietet die Bereitstellung keinen funktionierenden SMS-Dienst, wird diese Methode auf der Anmeldeseite nicht angeboten); und, wenn Administratoren die Unternehmensanmeldung konfiguriert haben, je eine Schaltfläche pro Anbieter auf der Anmeldeseite (jede zeigt den Namen, den der Administrator ihr gegeben hat). Passwort vergessen: Über „Passwort vergessen?“ auf der Anmeldeseite per E-Mail-Link oder SMS-Code zurücksetzen (fehlt ein funktionierender E-Mail- oder SMS-Dienst, sagt die Seite, dass der Dienst nicht konfiguriert ist). Nach 5 falschen Passwörtern in Folge wird das Konto vorübergehend für 10 Minuten gesperrt; die Seite sagt, wie lange gewartet werden muss, und die Anmeldung mit SMS-Code funktioniert weiterhin. Eine E-Mail-Adresse ohne Konto erhält nach derselben Zahl falscher Passwörter dieselbe Meldung. In einer Bereitstellung mit öffentlicher Online-Demo wird das veröffentlichte Testkonto nicht gesperrt. Wenden Sie sich an einen Administrator, wenn das Konto deaktiviert oder gesperrt ist.',
            },
            {
              type: 'para',
              text: 'Ist die Selbstregistrierung eingeschaltet, bietet die Registrierungsseite zwei Wege: den E-Mail-Code-Weg (E-Mail-Adresse, Anzeigename und Passwort eingeben, den Nutzungsbedingungen zustimmen und mit dem 6-stelligen Code aus der E-Mail abschließen); und, wenn die Bereitstellung einen funktionierenden SMS-Dienst hat, den Telefonnummern-Weg (SMS-Code empfangen; das Konto wird beim Absenden aktiv). Hat ein Administrator in den Systemeinstellungen einen Registrierungseinladungscode festgelegt, muss er zum Registrieren korrekt eingegeben werden (Groß- und Kleinschreibung wird unterschieden); ohne gesetzten Code hat das Formular kein solches Feld. Ein selbst registriertes Konto ist immer ein normaler Benutzer ohne jeden Kundenbereich; ein Administrator muss unter „Benutzer“ im Backoffice erst Kunden zuweisen, bevor es BOMs hochladen kann. Administratoren können die Selbstregistrierung in den Systemeinstellungen auch abschalten; der E-Mail-Weg verbirgt sich, solange die Bereitstellung keinen funktionierenden E-Mail-Dienst hat, und der Telefonweg erscheint nicht ohne funktionierenden SMS-Dienst; beide kehren zurück, sobald der Dienst konfiguriert ist. Die Einträge in der Seitenleiste folgen den Berechtigungen: Ein Eintrag, für den Sie keine Berechtigung besitzen, erscheint erst gar nicht, statt erst nach dem Anklicken zu scheitern. Auf einem breiten Bildschirm reduziert die Schaltfläche neben der Marke oben in der Seitenleiste sie auf eine Leiste aus Symbolen (im Browser gemerkt); in einem schmalen Fenster (1200 px oder weniger) wird die Seitenleiste zu einer Schublade — öffnen Sie sie mit der Menüschaltfläche in der Kopfleiste; sie schließt beim Seitenwechsel, mit Esc oder durch einen Klick auf den Hintergrund. Welche Berechtigungen eine Rolle gewährt und ob ihr Datenbereich alles oder ausgewählte Kunden umfasst, konfiguriert ein Systemadministrator unter „Rollen“ im Backoffice — ganz ohne Codeänderung.',
            },
            {
              type: 'note',
              text: 'Der farbige Punkt am unteren Rand der Seitenleiste zeigt den Zustand der Dienste: grün = fehlerfrei, gelb = teilweise beeinträchtigt, rot = nicht erreichbar. Für Details mit der Maus darüberfahren.',
            },
          ],
        },
        {
          id: 'ug-profile',
          title: '1.4 Profil, Favoriten und meine BOMs',
          blocks: [
            {
              type: 'para',
              text: 'Das „Profil“ im Kontomenü des Seitenkopfs (/account/profile) verwaltet, wie Sie für andere erscheinen: der Anzeigename (sobald gesetzt, ersetzt er im Seitenkopf und im Kontomenü die E-Mail-Adresse, höchstens 40 Zeichen), die Position, die Organisation und der Avatar.',
            },
            {
              type: 'table',
              head: ['Funktion', 'So wird sie benutzt'],
              rows: [
                [
                  'Avatar',
                  'Wählen Sie eine PNG- / JPEG- / WebP-Datei (höchstens 512 KB) und laden Sie sie hoch: Der Server prüft den Dateikopf, nimmt sie dann an, schneidet sie mittig quadratisch zu und erzeugt ein 384-Pixel-WebP-Original; die quadratische Vorschau auf der Seite zeigt genau diesen Zuschnitt, und die Seiten rufen je nach Bedarf die Größen 96 / 192 / 384 ab. Der Seitenkopf aktualisiert sich sofort nach der Änderung; „Avatar löschen“ entfernt die gespeicherte Datei samt Datensatz und kehrt zum Initialenkreis zurück',
                ],
                [
                  'Benutzer-ID',
                  'Eine feste Kennung, die beim Anlegen des Kontos erzeugt wird (ein U gefolgt von 8 Zeichen), eindeutig und unveränderlich. Teilen Sie sie statt Ihrer E-Mail-Adresse, wenn jemand Ihr Profil finden soll — weder die Avatar-Adresse noch der Seitenkopf zeigen Ihre E-Mail-Adresse. „Kopieren“ daneben kopiert sie in die Zwischenablage',
                ],
                [
                  'E-Mail und Telefon',
                  'Auf dieser Seite schreibgeschützt: Die Telefonnummer ändert ein Administrator, Passwort und zweistufige Verifizierung ändern Sie auf der Seite Kontosicherheit. Der Seitenkopf aktualisiert sich sofort nach dem Speichern',
                ],
              ],
            },
            {
              type: 'para',
              text: 'Favoriten: Die Bauteilsuche-Liste und der Kopf der Bauteildetailseite haben beide einen Stern — klicken Sie auf „Zu Favoriten hinzufügen“, erneut klicken entfernt. Favoriten sind privat pro Konto, eines je Bauteil, und wiederholtes Klicken auf denselben Stern führt nie zu einem Fehler. „Meine Favoriten“ in der Gruppe „Konto“ der Seitenleiste (/account/favorites) listet die Bauteile, die Sie favorisiert haben: Bauteilcode, Name, Hersteller, Teilenummer und die Zeit, jede Zeile verlinkt zur Bauteildetailseite. Wird Ihr Konto gelöscht, werden Ihre Favoriten gelöscht; wird ein Bauteil gelöscht, verschwindet es aus allen Listen.',
            },
            {
              type: 'para',
              text: 'Meine BOMs (/account/my-boms) hat zwei Registerkarten: „Von mir hochgeladen“ listet die BOMs, deren Hochlader Sie sind; „Von mir geprüft“ listet die BOMs, bei denen Sie eine Prüfentscheidung festgehalten haben (eine Zeile je BOM, mit der letzten Prüfzeit). Beide Registerkarten sind nach Ihrem Datenbereich gefiltert — was außerhalb liegt, erscheint nicht; die Zeilen verlinken zur BOM-Detailseite.',
            },
          ],
        },
        {
          id: 'ug-security',
          title: '1.5 Kontosicherheit',
          blocks: [
            {
              type: 'para',
              text: 'Die Seite Kontosicherheit (/account/security, geöffnet über das Kontomenü im Seitenkopf) ist Ihre eigene Seite mit Sicherheitseinstellungen. Ihre Beschriftungen folgen der Sprache der Oberfläche; die Tabelle listet die Bezeichnungen der deutschen Oberfläche auf, in Klammern steht der englische Name:',
            },
            {
              type: 'table',
              head: [
                'Funktion (deutscher Oberflächenname, englischer Name in Klammern)',
                'So wird sie benutzt',
              ],
              rows: [
                [
                  'Zweistufige Verifizierung (Two-factor authentication)',
                  'Zusätzlich zum Passwort geben Sie einen 6-stelligen Code aus einem Authenticator ein (er wechselt alle 30 Sekunden; Google Authenticator, Microsoft Authenticator und 1Password funktionieren alle). Mit „Zweistufige Verifizierung aktivieren (Start enabling it)“ erhalten Sie den Base32-Schlüssel, legen Sie ihn im Authenticator ab und speichern Sie die 8 einmaligen Wiederherstellungscodes offline (sie werden nur einmal angezeigt); danach geben Sie den aktuellen Code ein und klicken auf „Verifizieren und aktivieren (Confirm)“',
                ],
                [
                  'Deaktivieren',
                  'Geben Sie den aktuellen Code oder einen Wiederherstellungscode ein, dann „Zweistufige Verifizierung deaktivieren (Disable it)“. Ist das Telefon verloren und die Wiederherstellungscodes sind aufgebraucht, bitten Sie einen Administrator mit der Berechtigung „Benutzer: Verwalten“, sie im Backoffice für Sie auszuschalten',
                ],
                [
                  'Aktive Sitzungen (Active sessions)',
                  'Listet Anmeldezeit und Ablauf jeder Sitzung auf. Mit „Abmelden (Sign one session out)“ wird eine Sitzung sofort widerrufen — nützlich, wenn Sie das Abmelden an einem gemeinsam genutzten Computer vergessen haben; „Überall abmelden (Sign out everywhere)“ meldet Sie auf jedem Gerät ab, auch auf dem aktuellen — nach einer Passwortänderung oder bei Verdacht auf eine Kontoübernahme',
                ],
                [
                  'Unternehmenskonten (Enterprise accounts)',
                  'Wenn Administratoren die Unternehmensanmeldung konfiguriert haben, listet dieser Block die mit Ihrem Konto verknüpften externen Identitäten (Anbieter, Verknüpfungszeit, letzte Anmeldung) und bietet an, einen neuen Anbieter zu verknüpfen: Klicken Sie auf „Verknüpfen“, um zur Autorisierungsseite des Unternehmens zu wechseln, und kehren Sie danach zurück. Das Aufheben der Verknüpfung verlangt zwei Bestätigungen; ein Konto, dessen Unternehmensidentität sein einziger verbleibender Anmeldeweg ist, kann sie nicht aufheben. Die Unternehmensanmeldung ersetzt nur den Anmeldungsschritt; Berechtigungen, Rollen und Kundenbereich werden weiterhin in AutoBOM verwaltet. Führt eine Unternehmensanmelde-Schaltfläche auf der Anmeldeseite nicht zum Ziel, erscheint eine kurze Meldung (in der Sprache der Oberfläche): Die Unternehmensanmeldung ist vorübergehend nicht verfügbar, wenden Sie sich an einen Administrator (Fehlkonfiguration der Bereitstellung oder Unternehmensdienst nicht erreichbar); Ihre E-Mail-Adresse wurde von der Unternehmensseite nicht verifiziert; es wurde keine verwendbare E-Mail-Adresse zurückgegeben; das Konto ist noch nicht registriert und ein Administrator muss es einrichten — keine dieser Meldungen verrät, ob zu dieser E-Mail-Adresse ein Konto existiert. Ist das Konto deaktiviert oder gesperrt, wenden Sie sich an einen Administrator; wenn eine Meldung auffordert, die Anmeldung neu zu starten, gehen Sie zur Anmeldeseite zurück und klicken Sie erneut auf die Schaltfläche',
                ],
                [
                  'Benachrichtigungssprache (Notification language)',
                  'An Sie gesendete Benachrichtigungs-E-Mails (Prüfzuweisungen und Erinnerungen an überfällige Prüfungen, Freigabeergebnisse, Erwähnungen in Kommentaren, Materialänderungsanträge, Hinweise zum Kontingent des API-Schlüssels) werden in der hier gewählten Sprache verfasst. Solange nichts gewählt ist, zeigt die Seite „Systemstandard (Chinesisch)“. Wählen Sie eine Sprache und klicken Sie auf „Speichern“: Die Einstellung gilt sofort, und alle danach gesendeten E-Mails verwenden sie. Diese Einstellung ist unabhängig von der Sprache der Oberfläche im Seitenkopf; Glocke und Benachrichtigungsseite folgen der Sprache der Oberfläche',
                ],
                [
                  'Meine API-Nutzung (My API usage)',
                  'Ein Link zu /account/api-usage: die heutigen Konvertierungen gegen das Tageskontingent jedes API-Schlüssels unter Ihrem Namen sowie die Anfragen und Konvertierungen der letzten 7 Tage, als CSV exportierbar',
                ],
              ],
            },
            {
              type: 'note',
              text: 'Nach dem Aktivieren der zweistufigen Verifizierung kommt bei der Anmeldung ein Schritt hinzu: Sowohl die Passwort-Anmeldung als auch die SMS-Code-Anmeldung verlangen danach einen Authenticator-Code oder einen Wiederherstellungscode (bei der SMS-Anmeldung nach dem SMS-Code). Bereits angemeldete Sitzungen bleiben gültig, API-Schlüssel, die die offene API aufrufen, sind nicht betroffen, und Single Sign-On verlangt keinen Code.',
            },
            {
              type: 'para',
              text: 'Abmelden und das Widerrufen einer Sitzung löschen beide den Sitzungseintrag auf dem Server, sodass frühere Token sofort ungültig werden. Eine „Angemeldet bleiben“-Sitzung dauert 30 Tage, sonst 8 Stunden. Erfolgreiche Anmeldungen, fehlgeschlagene Anmeldungen (das versuchte Konto wird protokolliert, nie das Passwort), durch den Kontostatus blockierte Anmeldungen und Abmeldungen landen alle im Audit-Log. Das Standard-Passwort, das der initiale Administrator im Schnellstart verwendet, ist nur für den eigenen Rechner gedacht: Eine Produktiv-Bereitstellung lehnt die Anmeldung damit ab, und die Seite erklärt, warum und wie der Administrator das Passwort ändern sollte.',
            },
          ],
        },
      ],
    },
    {
      id: 'ug-bom',
      title: '2. BOM-Konvertierung',
      sections: [
        {
          id: 'ug-upload',
          title: '2.1 Upload und Importaufträge',
          blocks: [
            {
              type: 'para',
              text: 'Nach dem Upload speichert das System die Datei, erkennt die Kopfzeile, parst Zeilen, extrahiert Parameter und erzeugt Zuordnungskandidaten. Wird dieselbe Datei für denselben Kunden ein zweites Mal hochgeladen, wird sie als Duplikat übersprungen.',
            },
            {
              type: 'steps',
              items: [
                'Öffnen Sie die „BOM-Konvertierung“ und wählen Sie den Kunden, zu dem diese BOM gehört (erforderlich).',
                'Wählen Sie die Excel-Datei (.xlsx und .xlsm werden unterstützt).',
                'Wählen Sie unter „Materialbibliothek“, gegen welche Bibliothek dieses BOM gematcht wird: die Systembibliothek oder eine selbst angelegte Bibliothek (haben Sie eine, ist sie vorausgewählt; siehe 3.2).',
                'Hat der Kunde Importprofile (Kopfzeile, Spaltenaliase, Vorverarbeitung), wählen Sie eines; andernfalls wird das Standardprofil des Kunden verwendet.',
                'Nach dem Absenden bestätigt die Seite, dass der Auftrag erstellt wurde, und verlinkt auf seine Details; das Parsen läuft in der Hintergrund-Warteschlange.',
                'Verfolgen Sie auf der Auftragsdetailseite die Zahlen der Staging-Validierung, die geparsten Zeilen und den Zuordnungsfortschritt; bei einem Fehler erscheint ein verständlicher Grund.',
              ],
            },
            {
              type: 'para',
              text: 'Vor dem Upload können Sie über „Vorschau des Parsens vor dem Hochladen“ die ersten 10 geparsten Zeilen und übersprungene Zeilen mit exakt demselben Parser wie der Worker prüfen (nichts wird gespeichert). Bei nicht standardmäßigen Kopfzeilen, Summen-/DNP-Zeilen oder Mengen, die aus RefDes-Zählungen abgeleitet werden sollen, öffnen Sie über die Seitenleiste „Regeln → Importprofile“ und entwerfen und testen Sie Kundenprofile visuell, ohne JSON von Hand zu schreiben. Um eine feste Kombination aus Importprofil, Zuordnungsprofil und Exportvorlage gemeinsam wiederzuverwenden, bündeln Sie sie unter „Regeln → Konvertierungsprofile“ und wenden Sie sie beim Upload mit einem Klick an.',
            },
            {
              type: 'para',
              text: 'Keine BOM zur Hand? Benutzen Sie „Beispieldatei ausprobieren“: Das Aufklappmenü listet die mit dieser Bereitstellung mitgelieferten Beispiel-BOMs auf („Empfohlene Beispiele“ stehen oben, mit Zeilenzahl und wofür jede geeignet ist; die übrigen sind nach Ordner gruppiert). Wählen Sie eine aus und klicken Sie auf „Verwenden“; die Datei geht in den Upload-Ablauf, und Vorschau-Parsing und Absenden unterscheiden sich nicht von einer selbst gewählten Datei. Empfohlene Beispiele bringen ihren Kunden mit: Nach der Auswahl wechselt der Kunde automatisch zu ihm, und die Seite weist darauf hin; möchten Sie einen anderen, wählen Sie selbst einen anderen Kunden aus. „Diese Beispieldatei herunterladen“ speichert sie auf Ihrem Rechner, und „Eigene Datei verwenden“ schaltet zurück auf den manuellen Upload. Beispiele durchlaufen den normalen Import: Dieselbe Datei wird je Kunde nur einmal importiert, ein erneuter Upload zeigt die Meldung, dass eine BOM mit demselben Hash bereits existiert. Der Block erscheint nicht in Bereitstellungen ohne Beispielverzeichnis.',
            },
            {
              type: 'table',
              head: ['Meldung', 'Bedeutung und was zu tun ist'],
              rows: [
                ['Nicht unterstützter Dateityp', 'Nur .xlsx und .xlsm werden akzeptiert.'],
                [
                  'Die Arbeitsmappe kann nicht gelesen werden',
                  'Die Datei lässt sich nicht öffnen: Sie ist keine lesbare Excel-Arbeitsmappe oder beschädigt. Öffnen Sie sie in Excel, speichern Sie sie als .xlsx und laden Sie diese Datei hoch.',
                ],
                [
                  'Datei überschreitet das Größenlimit',
                  'Teilen Sie die Arbeitsmappe oder bitten Sie einen Administrator, das Limit zu erhöhen.',
                ],
                [
                  'Keine BOM-Datenzeilen erkannt',
                  'Prüfen Sie, ob die Kopfzeile erkennbare Spalten enthält (Kunden-PN / RefDes / Beschreibung), oder wählen Sie ein Kunden-Importprofil.',
                ],
                [
                  'Ihr Konto kann für diesen Kunden keine BOMs konvertieren',
                  'Der Kunde liegt außerhalb des Bereichs des Kontos; wenden Sie sich an einen Administrator.',
                ],
              ],
            },
          ],
        },
        {
          id: 'ug-projects',
          title: '2.2 Projekte und Kundenpräferenzen',
          blocks: [
            {
              type: 'para',
              text: 'Eine BOM gehört zu einem Kunden; ein Kunde hat oft mehrere Modelle oder Projekte, und jedes Projekt hat mehrere Revisionen (V1, V2, V3). „Workbench → Projekte“ in der Seitenleiste gruppiert die BOMs eines Projekts zusammen und hält die Vorgaben jedes Kunden an einem Ort. Das Ansehen der Seite erfordert die Berechtigung „Kunden: Anzeigen“; das Anlegen, Bearbeiten und Löschen von Projekten und das Ändern von Präferenzen erfordert „Kunden: Bearbeiten“, und der Kunde muss in Ihrem Datenbereich liegen. „Kunden“ (Workbench → Kunden, `/customers`, seit v2.35.0) pflegt die Kundenstammdaten auf einer eigenen Seite: Suche nach Name, Code, Alias oder Notizen und Filter nach Status, Anlegen, Bearbeiten und Löschen von Kunden sowie Excel-Import und -Export (Importe laufen über Staging und Warteschlange eines Importauftrags); Ansehen erfordert „Kunden: Anzeigen“, Schreiben und Importieren „Kunden: Bearbeiten“ (Importieren erfordert zusätzlich „Datenimport“).',
            },
            {
              type: 'table',
              head: ['Projektliste', 'Was sie leistet'],
              rows: [
                [
                  'Vier Zahlen oben',
                  'Projekte insgesamt, Projekte in Arbeit, zugeordnete BOMs und wie viele davon die Prüfung abwarten',
                ],
                [
                  'Neues Projekt',
                  'Kunden wählen und einen Namen eingeben; bleibt der Code leer, wird er aus dem Namen erzeugt. Der Status lautet In Arbeit, Zurückgestellt oder Archiviert',
                ],
                [
                  'Bearbeiten',
                  'Eine Umbenennung wird an die BOMs des Projekts weitergegeben; sobald das Projekt BOMs hat, lässt sich der Kunde nicht mehr ändern',
                ],
                [
                  'Löschen',
                  'Fragt zuerst nach einer Bestätigung. Ein Projekt, das noch BOMs hat, lässt sich nicht löschen — verschieben Sie diese BOMs zuerst in ein anderes Projekt. Das Löschen eines Projekts berührt weder erzeugte Exportdateien noch Audit-Einträge',
                ],
              ],
            },
            {
              type: 'para',
              text: 'Die Projekt-Detailseite listet jede Revision des Projekts mit Status und Prüfungsfortschritt. „BOM für dieses Projekt hochladen“ oben öffnet die Upload-Seite mit vorausgewähltem Projekt, der Link zur Prüfwarteschlange öffnet die auf das Projekt gefilterte Warteschlange, und „Neueste 2 vergleichen“ erscheint, sobald das Projekt zwei oder mehr BOMs mit abgeschlossener Zuordnung hat, und führt direkt zum Versionsvergleich.',
            },
            {
              type: 'para',
              text: 'Eine BOM wird auf drei Weisen einem Projekt zugeordnet: das Projekt beim Hochladen wählen; es beim Triagieren in der Prüfwarteschlange festlegen oder ändern; das Projektfeld beim Aufruf der offenen API mitgeben. Die Zuordnung beeinflusst nur Gruppierung und Filter, nicht die Konvertierung selbst. Beim Hochladen lässt sich zusätzlich das automatische Übernehmen ankreuzen: Sobald die Zuordnung abgeschlossen ist, werden die Entscheidungen unveränderter Zeilen von der zuletzt abgeschlossenen BOM dieses Projekts übernommen (sie erfordert die Berechtigung „BOM: manuelle Prüfung“ und lässt sich in den Systemeinstellungen insgesamt abschalten).',
            },
            {
              type: 'table',
              head: ['Kundenpräferenz (Registerkarte „Kundenpräferenzen“)', 'Wo sie greift'],
              rows: [
                [
                  'Bevorzugte Exportvorlage',
                  'Beim Erzeugen eines Exports oder Lieferpakets ohne angegebene Vorlage: die bevorzugte Vorlage des Kunden → die standardmäßig aktivierte Vorlage des Kunden → die global standardmäßig aktivierte Vorlage → das klassische 30-Spalten-Format',
                ],
                [
                  'Bevorzugtes Zuordnungsprofil',
                  'Gilt, wenn ein Zuordnungslauf ohne ausdrücklich gewähltes Profil startet (auf der Upload-Seite nichts gewählt, im Konvertierungsprofil nichts gebunden, beim erneuten Ausführen nichts gewählt); danach folgen das standardmäßig aktivierte Profil des Kunden → das global standardmäßig aktivierte Profil → die Systemstandard-Strategie',
                ],
                [
                  'Ersatzmaterial-Strategie',
                  'Alle drei Werte sind wirksam. „Strikte Hersteller-PN“ schaltet alle vier Ersatzmaterial-Wege ab, sodass nur nach Wahrheitstabelle und Hersteller-PN (exakt und Alias) zugeordnet wird; „Erfordert verstärkte Prüfung“ verlangt vor dem Bestätigen eines Ersatzmaterials eine schriftliche Begründung, und Sammel- oder Ein-Klick-Bestätigungen ohne Begründung lassen die Ersatzmaterial-Zeilen für die zeilenweise Bearbeitung offen; „Ersatzmaterialien zulassen“ markiert Ersatzmaterial-Zeilen und bestätigt sie wie üblich',
                ],
                [
                  'Prüfungsfrist (Stunden)',
                  'Setzt das Fälligkeitsdatum, wenn BOMs dieses Kunden in die Prüfwarteschlange kommen, mit Erinnerungen davor und danach; ist es leer, gilt die Standard-Prüfungsfrist in den Systemeinstellungen',
                ],
                [
                  'Bevorzugte Marken',
                  'Mehrere Marken, durch Kommas getrennt; gibt einen Marken-Bonus, wenn das Zuordnungsprofil selbst keine bevorzugten Hersteller konfiguriert',
                ],
                [
                  'Vier-Augen-Freigabe',
                  'Ist sie aktiviert, brauchen BOMs dieses Kunden nach der Prüfung die Freigabe einer zweiten Person, bevor sie exportiert, heruntergeladen oder als Lieferpaket gepackt werden können',
                ],
              ],
            },
            {
              type: 'note',
              text: 'Ein Ersatzmaterial ist das Material, dem die Zuordnung ausweicht, wenn die Bibliothek für die Teilenummer kein Material hat: ein Kandidat aus Fuzzy-PN-Abgleich, Parameterabgleich, Stufen-Fallback oder Beschreibungs-Schlüsselwörtern (Wahrheitstabelle, exakte PN-Treffer und exakte Alias-Treffer zählen nicht). Jeder Zuordnungslauf hält die Zeilen fest, deren bester Kandidat ein Ersatzmaterial ist, und woher es stammt: Die Prüfwarteschlange zeigt die Zahl der Ersatzmaterial-Zeilen unter den offenen Zeilen, die Detailseite eines Zuordnungslaufs hat einen Abschnitt „Ersatzmaterial-Zeilen“, und die Prüf-Workbench markiert diese Zeilen und bietet einen Filter „Ersatzmaterialien“. Vor dem Upgrade abgeschlossene Zuordnungen haben keine zeilenweise Markierung; ordnen Sie erneut zu, dann erscheint sie. Die schriftliche Begründung zum Bestätigen eines Ersatzmaterials ist davon unberührt. Die Prüfung folgt der aktuellen Einstellung des Kunden: Wurde der Kunde umgestellt auf „Erfordert verstärkte Prüfung“, während die Prüf-Workbench bereits geöffnet ist, wird die nächste Bestätigung eines Ersatzmaterials mit einer Meldung abgelehnt, und die Seite aktualisiert ihre Daten; bestätigen Sie erneut, öffnet sich zuerst der Begründungs-Dialog.',
            },
          ],
        },
        {
          id: 'ug-detail',
          title: '2.3 BOM-Details und manuelle Prüfung',
          blocks: [
            {
              type: 'para',
              text: 'Die Detailseite ist der Hauptarbeitsbereich. Die Leiste oben fasst die gesamte Datei zusammen: Status, Kunde, Zeilenzahl, Zuordnungsquote, auf die Prüfung wartende Zeilen (ein Klick öffnet nur diese Zeilen) und die Regelversion, die die Ergebnisse erzeugt hat.',
            },
            {
              type: 'table',
              head: ['Registerkarte', 'Inhalt', 'Wann benutzen'],
              rows: [
                [
                  'Rohzeilen',
                  'Quellspalten, Zeilenstatus und Zeilenaktionen',
                  'Ablehnen, zurückstellen, ignorieren oder ein Material manuell zuordnen',
                ],
                [
                  'Normalisiert',
                  'Gehäuse, PCB-Lage und die normalisierten Daten jeder Zeile',
                  'Prüfen, wie eine Beschreibung geparst wurde',
                ],
                [
                  'Kandidaten',
                  'Sortierte Kandidaten mit Scores und Begründungen',
                  'Den zu verwendenden Kandidaten bestätigen',
                ],
                [
                  'Prüfungen',
                  'Manuelle Entscheidungen mit Prüfer und Zeitpunkt',
                  'Wer was wann entschieden hat',
                ],
                [
                  'Zeitleiste',
                  'Upload-, Parsing-, Zuordnungs-, Prüfungs- und Export-Ereignisse',
                  'Die Geschichte der BOM nachvollziehen',
                ],
                ['Audit', 'Zu dieser BOM gehörende Audit-Einträge', 'Nachvollziehbarkeit'],
              ],
            },
            {
              type: 'table',
              head: ['Aktion', 'Wirkung'],
              rows: [
                ['Bestätigen', 'Markiert den Kandidaten als ausgewählt; die Zeile wird Bestätigt'],
                ['Ablehnen', 'Lehnt alle Kandidaten der Zeile ab'],
                ['Zurückstellen', 'Stellt die Zeile zurück auf „Zu prüfen“'],
                ['Ignorieren', 'Schließt die Zeile vom Ergebnis aus'],
                [
                  'Zuordnen',
                  'Ordnet von Hand ein Material zu, wenn kein Kandidat passt: das eingeblendete Panel sucht nach Code, Name oder PN und akzeptiert auch einen vollständigen Materialcode',
                ],
              ],
            },
            {
              type: 'para',
              text: 'Zeilen werden seitenweise angezeigt (100 pro Seite). Der Statusfilter und das Suchfeld (Zeilennummer, RefDes oder PN) werden auf dem Server angewendet, funktionieren also auch bei BOMs mit Tausenden Zeilen, und eine gefilterte Ansicht lässt sich als Link weitergeben.',
            },
            {
              type: 'para',
              text: 'Bestückungslage: Haben die Zeilen eine Lagenspalte, erscheint unter den Registerkarten eine Leiste „Bestückungslage“ — „Alle“, jede Lage und „Ohne Lage“ mit ihrer Zeilenzahl (für die ganze Datei gezählt) — samt einem Schalter „Nach Lage gruppieren“. Die Lagennummer wird aus dem Wortlaut dieser Spalte abgeleitet: Top oder ein Wort für die Oberseite ergibt Lage 1, Bottom oder ein Wort für die Unterseite Lage 2, eine Zahl wird übernommen (bis zu vier Stellen), und eine auf beiden Seiten bestückte Zeile zählt in beiden Lagen; leere Zellen und nicht erkannte Formulierungen fallen unter „Ohne Lage“. Ein Klick auf eine Lage zeigt nur ihre Zeilen (die Adresszeile trägt die Lage, sie lässt sich mit dem Statusfilter und dem Suchfeld kombinieren). Mit „Nach Lage gruppieren“ werden die Zeilen nach Lage sortiert, und jede Gruppe bekommt eine Kopfzeile (die Lage und ihre Zeilenzahl, mit „Fortsetzung“ markiert, wenn sie die Gruppe der vorigen Seite fortsetzt). Die Spalte „Lage“ der Registerkarte „Normalisiert“ zeigt den abgeleiteten Namen, der Ausgangstext steht im Tooltip. Um nur eine Lage zu exportieren, wählt man sie im „Exportumfang“ der Symbolleiste und klickt auf „Export erzeugen“ (dieselbe Berechtigung wie beim vollständigen Export): Die Datei enthält nur die Zeilen dieser Lage, lädt sich fertig gestellt von selbst herunter, trägt die Lage im Dateinamen (zum Beispiel -Lage 1) und ersetzt nicht das vollständige „Ergebnis herunterladen“. Die Vergleichsseite lässt sich ebenfalls nach Lage filtern (die sechs Zahlen folgen der Lage; das Übernehmen von Entscheidungen gilt weiterhin für den ganzen BOM). Exportvorlagen gewinnen die Datenquellen „Lagen-Nr.“ und „Lage“. Die Beispiel-BOMs des Beispieldatenpakets haben keine Lagenspalte.',
            },
            {
              type: 'para',
              text: 'Kommt man über einen Link auf eine einzelne Zeile — aus der Registerkarte „Wahrheitstabellen-Prüfung“ von „Berichte und Lieferregister“ oder aus einer Simulation vor dem Veröffentlichen —, springt die Seite auf die Seite mit dieser Zeile und hebt sie hervor: Eine Zeile mit Kandidaten öffnet die Registerkarte „Kandidaten“, eine Zeile ohne Kandidaten bleibt auf „Rohzeilen“. Nach dem Blättern oder Filtern ist die Hervorhebung weg.',
            },
            {
              type: 'note',
              text: 'Das erneute Ausführen der Zuordnung behält manuelle Entscheidungen: Zeilen, deren Kandidatenliste sich nicht geändert hat, bleiben bestätigt oder abgelehnt, und manuelle Zuordnungen sowie ignorierte Zeilen ohne Kandidaten bleiben ebenfalls erhalten. Nur Zeilen mit geänderten Kandidaten brauchen eine neue Prüfung. Das erneute Parsen baut die Zeilen aus der Quelldatei neu auf; beide Aktionen fragen vorher nach einer Bestätigung.',
            },
            {
              type: 'para',
              text: 'Welche Kandidaten jede Zeile erhält, entscheidet ein „Zuordnungsprofil“ (Kandidatenanzahl, Gewichtungen und Schwellenwerte, Strategie-Schalter, Materialfilter und bevorzugte Hersteller). Die Systemstandard-Strategie passt für die meisten Kunden; um sie anzupassen, öffnen Sie „Regeln → Zuordnungsprofile“ in der Seitenleiste und wählen Sie vor dem Speichern eine BOM und „Testlauf starten“, um zu sehen, welche Zeilen sich ändern würden. Ein Profil kann als Standard eines Kunden hinterlegt werden, und es lässt sich auch ad hoc neben „Zuordnung erneut ausführen“ wählen.',
            },
            {
              type: 'para',
              text: 'Versionsvergleich und Übernehmen: Schickt der Kunde eine neue Revision einer BOM, muss die ganze BOM nicht erneut geprüft werden. Die Vergleichsseite hat vier Eingänge: „BOM-Vergleich“ in der Gruppe Workbench der Seitenleiste, das Panel „BOM-Vergleich (Diff wie in Git)“ in der Übersicht, „Revisionen vergleichen“ in der Werkzeugleiste der BOM-Detailseite und „Neueste 2 vergleichen“ auf der Projekt-Detailseite. Beim ersten Öffnen listet das Startpanel fertige Versionspaare desselben Projekts (klicken Sie auf „Nebeneinander anzeigen“); Sie können auch die Baseline-Revision (alt) und die Zielrevision (neu) desselben Kunden in den beiden Auswahllisten oben wählen. Jede Zeile wird als Unverändert, RefDes verschoben, Geändert, Hinzugefügt oder Gelöscht eingestuft. Zeilen, die in der alten Revision eine Entscheidung haben, in der neuen noch keine und sonst völlig unverändert sind, werden als übernehmbar markiert; „Unveränderte übernehmen“ wendet die alten Entscheidungen auf die entsprechenden Zeilen der neuen Revision an — Entscheidungen werden nur angehängt, Zeilen mit bereits vorhandener Entscheidung in der neuen Revision werden nie überschrieben, und ein in der alten Revision bestätigtes Material, das nicht mehr unter den Kandidaten ist, wird als manuelle Zuordnung dieses Materials übernommen. Mit beim Upload angekreuztem automatischen Übernehmen geschieht dies von selbst, sobald die Zuordnung abgeschlossen ist. Ein Unter-BOM, auf das die übernommene Zeile in der Baseline verweist, wird ebenfalls auf dieselbe Zeile der Zielversion übernommen (jeder Verweis wird vorher noch einmal geprüft, und ein bereits auf der Zielzeile gesetzter Verweis wird nicht überschrieben; Zeilen, deren Verweis nicht übernommen werden konnte, stehen nach dem Übernehmen zeilenweise mit dem Grund im Hinweis, die Prüfentscheidungen werden trotzdem übernommen). Geänderte und hinzugefügte Zeilen brauchen immer eine neue Prüfung; das Übernehmen erfordert die Berechtigung „BOM: manuelle Prüfung“.',
            },
            {
              type: 'para',
              text: 'Nebeneinander: Die Vergleichsseite hat drei Ansichten, „Nebeneinander“ (Standard), „Zeilenweise“ und „Nach Material“. „Nebeneinander“ stellt die beiden Revisionen wie ein Git-Diff gegenüber, die alte links und die neue rechts, jeweils mit Zeilennummer; geänderte Zellen sind links rötlich und rechts grünlich, hinzugefügte Zeilen stehen nur rechts (mit +), entfernte nur links (mit −). Kreuzen Sie „Alle Felder“ an, um die Kunden-Teilenummer und die PCB-Lage hinzuzufügen; „Nur Unterschiede“ und „Übernehmbar“ grenzen die Liste wie zuvor ein, und jede unveränderte Zeile sowie jede Zeile mit verschobenem RefDes hat „Diese Zeile übernehmen“. „Vorherige“ und „Nächste“ über der Tabelle gehen die Unterschiede durch; auch die Tastatur funktioniert: ↑↓ wählen eine Zeile, c übernimmt die aktuelle Zeile, Eingabe öffnet ihre Prüfseite; ein Klick auf eine Zeile wählt sie ebenfalls. In einer geänderten Zelle werden die Wörter, die sich geändert haben, einzeln markiert (links durchgestrichen, rechts grün), wenn die beiden Werte ähnlich sind.',
            },
            {
              type: 'para',
              text: 'Verbrauch nach Material über beide Versionen: Die Ansicht „Nach Material“ fasst die Zeilen beider Versionen nach Material zusammen und zeigt, wie viel von jedem Material jede Version verwendet, auf welchen RefDes und welche Teile ersetzt wurden; jedes Material wird als „Neues Material“, „Entfallenes Material“, „Verbrauch gestiegen“, „Verbrauch gesunken“, „RefDes geändert“ oder „Unverändert“ eingestuft. Material ist bei einer manuellen Entscheidung das dort gewählte (markiert „Bestätigt“), sonst der automatisch passende Kandidat (markiert „Automatisch zugeordnet“); Zeilen ohne beides werden nach Teilenummer gruppiert, und Zeilen der neuen Version mit derselben Teilenummer schließen sich dem Material an, das in der alten Version anderswo bestätigt wurde; Zeilen, deren Kandidaten alle abgelehnt wurden, verwenden kein Material. Ein Zeilenpaar, das vorher und nachher zu unterschiedlichen Materialien führt, wird als Ersatzteil erfasst. Mit der Berechtigung „BOM: exportieren“ erzeugt „Als Excel exportieren“ die Datei im Hintergrund und lädt sie herunter, sobald sie fertig ist; die drei Blätter (Zusammenfassung, Nach Material, Zeilenweise) folgen der Sprache der Oberfläche.',
            },
            {
              type: 'para',
              text: 'Umwandlungsvergleich: Öffnen Sie „Umwandlungsvergleich“ in der Werkzeugleiste der BOM-Detailseite, um das ursprüngliche BOM und die umgewandelten Materialien nebeneinander zu sehen — links die Ursprungszeilen aus der Kundendatei, rechts die aus Ihrer Materialbibliothek zugeordneten Materialien, geänderte Zellen hervorgehoben; so ist für jedes Teil sichtbar, ob es ersetzt oder das Original behalten wurde. Jede Zeile hat einen Status: „Offen“ hat Kandidaten, aber noch keine Entscheidung; „Keine Zuordnung“ hat keinen einzigen Kandidaten; „Ersetzt“ ist eine Zeile, in der ein anderes Teil als das Original bestätigt wurde; „Original behalten“ ist eine Zeile, deren Kandidaten alle abgelehnt wurden oder deren bestätigtes Material das Originalteil ist; „Ignoriert“; „Wartet auf Zuordnung“ bei Zeilen, die noch nicht zugeordnet sind. Bei einer offenen Zeile bestätigt „Übernehmen“ das vorgeschlagene Material, und „Original behalten“ lehnt alle Kandidaten ab, sodass das umgewandelte BOM die Teilenummer des Kunden behält; „Ignorieren“ nimmt die Zeile von der Umwandlung aus, und eine Zeile ohne Zuordnung lässt sich im Prüfarbeitstisch manuell zuordnen. Kreuzen Sie mehrere Zeilen an, um „Ersten Kandidaten übernehmen“ oder „Original behalten“ gesammelt anzuwenden; eine falsche Entscheidung lässt sich in derselben Zeile rückgängig machen. „Nur Zeilen mit geändertem Teil“ ist standardmäßig angekreuzt; Filter und Seitenwechsel laufen über die Adressleiste. Entscheidungen landen in den Prüfungen, genau wie im Prüfarbeitstisch; entscheiden erfordert die Berechtigung „BOM: manuelle Prüfung“. „Vorherige“ und „Nächste“ stehen über der Tabelle; sobald eine Zeile ausgewählt ist, folgt unten im Fenster ein Panel mit allen Kandidaten dieser Zeile: Klicken Sie auf die nummerierte Schaltfläche vor einem Kandidaten oder drücken Sie die Taste 1–9, um diesen Kandidaten zu bestätigen (nicht nur den ersten); r behält das Originalteil, i ignoriert und o nimmt zurück, dieselben Tasten wie in der Prüfseite; Leertaste kreuzt die aktuelle Zeile an; nach jeder Entscheidung springt die Auswahl zur nächsten offenen Zeile. Links die Beschreibung gegen rechts den Materialnamen sowie die Herstellerartikelnummern links und rechts werden auf dieselbe Weise Wort für Wort markiert.',
            },
            {
              type: 'para',
              text: 'Zwei hochgeladene Dateien vergleichen: Wechseln Sie oben auf der Vergleichsseite zu „Zwei Dateien hochladen“, wählen Sie links die alte und rechts die neue Datei (Excel, .xlsx oder .xlsm) und klicken Sie auf „Prüfen und vergleichen“. Zuerst wird geprüft: Jede Datei braucht eine RefDes-Spalte und daneben eine Beschreibungs- oder eine Hersteller-Teilenummernspalte, um als BOM erkannt und in Datenzeilen geparst zu werden; eine Datei, die kein BOM ist, keine Datenzeilen hat oder sich nicht öffnen lässt, wird mit ihrer Seite gemeldet. Die Unterschiede erscheinen in derselben Nebeneinander-Ansicht, und jeder Unterschied (RefDes verschoben, geändert, hinzugefügt, entfernt) wird mit „Links behalten“ oder „Rechts übernehmen“ entschieden; „Alle offenen links behalten“ und „Alle offenen rechts übernehmen“ erledigen den Rest auf einmal. Sind alle Unterschiede entschieden, lädt „Ergebnis exportieren“ eine Excel-Datei herunter, deren erstes Blatt das zusammengeführte BOM ist (jede Zeile markiert als unverändert, rechts übernommen oder links behalten, mit den Zeilennummern beider Dateien) und deren zweites die Unterschiede auflistet. Die Dateien werden nur für diese Anfrage geparst; ein Vergleichseintrag wird mit der ersten Entscheidung angelegt und erst dann werden die beiden Dateien gespeichert (kein Auftrag wird erzeugt), siehe 2.11. Vergleichen erfordert die Berechtigung „BOM: hochladen und konvertieren“, Exportieren zusätzlich „BOM: exportieren“. „Vorherige“ und „Nächste“ stehen über der Tabelle; mit der Tastatur geht es schneller: ↑↓ wählen eine Zeile, 1 behält die linke Seite und 2 übernimmt die rechte Seite; nach jeder Entscheidung springt die Auswahl zum nächsten offenen Unterschied.',
            },
            {
              type: 'table',
              head: [
                'Lebenszyklusleiste (oben auf der Detailseite)',
                'Was sie leistet',
                'Nötige Berechtigung',
              ],
              rows: [
                [
                  'Phase',
                  'Automatisch aus Parsing, Prüfung, Vier-Augen-Freigabe und Liefer-/Archivstatus abgeleitet: Wird konvertiert → Wartet auf Prüfung → In Prüfung → Wartet auf Freigabe → Lieferbereit → Geliefert → Archiviert',
                  '—',
                ],
                [
                  'Als geliefert markieren / Lieferung wieder öffnen',
                  'Verfügbar, sobald jede Zeile geprüft ist und, wenn der Kunde es verlangt, die Freigabe bestanden ist; eine gelieferte BOM wird schreibgeschützt gesperrt, und das Wiederöffnen erfordert einen Grund',
                  'BOM: Lebenszyklus und Einfrieren',
                ],
                [
                  'Einfrieren / Einfrieren aufheben',
                  'Während des Einfrierens sind Prüfung, Übernehmen, Triagieren, Freigabe, Kommentare, erneutes Zuordnen und erneutes Parsen allesamt pausiert; Ansehen und Export bleiben verfügbar',
                  'BOM: Lebenszyklus und Einfrieren',
                ],
                [
                  'Archivieren / Archivierung aufheben',
                  'Eine archivierte BOM verlässt die Warteschlangen für ausstehende Prüfungen und Freigaben und bleibt schreibgeschützt; das Aufheben der Archivierung stellt die aktive Phase wieder her',
                  'BOM: Lebenszyklus und Einfrieren',
                ],
                [
                  'Zeilen aufteilen',
                  'Markieren Sie auf der Registerkarte „Rohzeilen“ Zeilen, geben Sie der neuen BOM eine Versionsbezeichnung und teilen Sie sie in eine neue BOM auf; die Zeilen, Kandidaten, Entscheidungen und Freigaben der Quell-BOM bleiben unberührt',
                  'BOM: hochladen und konvertieren',
                ],
                [
                  'BOMs zusammenführen',
                  '„BOMs zusammenführen“ in der Werkzeugleiste führt 2 bis 20 BOMs desselben Kunden zu einer neuen BOM zusammen, behält die Herkunft jeder Zeile in der gewählten Reihenfolge bei und kann die Zuordnung anstoßen; zusammengeführte und aufgeteilte BOMs lassen sich nicht aus einer Quelldatei neu parsen',
                  'BOM: hochladen und konvertieren',
                ],
              ],
            },
            {
              type: 'note',
              text: 'Jeder Übergang und jedes Einfrieren bzw. Einfrieren aufheben hängt einen schreibgeschützten Statusübergang an, sichtbar unter „Verlauf der Statusübergänge“ in der Lebenszyklusleiste und auf der Registerkarte „Zeitleiste“. Eine gelieferte oder eingefrorene BOM lässt sich weiterhin exportieren und als Lieferpaket packen — gesperrt sind die schreibenden Operationen, die das Ergebnis ändern.',
            },
          ],
        },
        {
          id: 'ug-export',
          title: '2.4 Export',
          blocks: [
            {
              type: 'para',
              text: '„Export erzeugen“ erstellt im Hintergrund eine konvertierte BOM-Datei aus dem letzten Zuordnungslauf und den aktuellen Prüfentscheidungen. Nach geänderten Entscheidungen erneut exportieren; frühere Exportdateien bleiben erhalten. Blattnamen, Spaltenüberschriften und erzeugte Werte (Zeilenstatus, Konfidenzstufe, Grund für Nichtzuordnung, Kandidatenquelle, Ergebnis der manuellen Prüfung und Zusammenfassung der Zuordnungsbasis) werden in der Exportsprache geschrieben: standardmäßig die Sprache der Oberfläche, oder eine der sechs Sprachen, gewählt in der Liste „Exportsprache“ des Exportdialogs.',
            },
            {
              type: 'steps',
              items: [
                'Sobald die Prüfung abgeschlossen ist, klicken Sie in der Werkzeugleiste der Detailseite auf „Export erzeugen“; der Exportauftrag geht in die Hintergrund-Warteschlange.',
                'Ist er fertig, bietet die Werkzeugleiste den Download der xlsx-Datei an.',
                'Der Export wird auch in die Zeitleiste und das Audit-Log geschrieben, sodass sich jede exportierte Datei bis zu der Person zurückverfolgen lässt, die ihn ausgelöst hat.',
              ],
            },
            {
              type: 'para',
              text: 'Die Arbeitsmappe hat zwei Blätter: die konvertierte BOM und „Manuelle Prüfergebnisse“ (Zeilenstatus, bestätigtes Material, ob es aus einem Kandidaten oder einer manuellen Zuordnung stammte, Prüfer, Zeitpunkt und Notiz jeder Zeile). Solange noch Zeilen offen sind, ist der Export ein Entwurf: Die Fußzeile nennt die Zahl der offenen Zeilen, und die Download-Schaltfläche trägt eine Entwurfs-Markierung. Für das vollständige Ergebnis zum Übergeben an einen Kunden siehe unten „Lieferpakete, Berichte und geplante Berichte“.',
            },
            {
              type: 'para',
              text: 'Interne Spalten sind standardmäßig ausgeblendet (seit dem 19.12.2026): die sechs internen Spalten des klassischen 30-Spalten-Formats (Kundenname, standardisierte Leistungsparameter, Hersteller-PN-Spalte, Materialcode, Materialname (zweites Blatt), Marke/Spezifikation) sind im Export standardmäßig ausgeblendet. Das sind ausgeblendete Excel-Spalten, keine Löschungen: Die Daten bleiben in der Datei und erscheinen wieder, wenn man in Excel die Nachbarspalten markiert und sie einblendet oder die Gliederungsschaltflächen über den Spalten aufklappt. Die Spalte „Materialcode“ trägt den AB-Code der Materialbibliothek. Der Exportbereich erhält ein Kontrollkästchen zum Anzeigen der internen Spalten, standardmäßig deaktiviert; ist es aktiviert, erscheinen die sechs Spalten wie gewohnt, und der Schichtexport unter dem Exportumfang folgt demselben Schalter. Das Blatt „Manuelle Prüfergebnisse“ ist nicht betroffen und zeigt weiterhin alle Spalten; in Exportvorlagen hat jede Spalte ebenfalls einen Schalter „Diese Spalte ausblenden“, und eine Spalte, deren Datenquelle eine interne Datenquelle ist, wird bei der Erstellung standardmäßig ausgeblendet.',
            },
            {
              type: 'note',
              text: 'Zwei weitere Spalten der traditionellen 30 Spalten tragen Daten der Materialbibliothek: die Spalte „Gesamtkosten“ schreibt den ursprünglichen Wert aus der Materialbibliothek (zuvor stand dort der Rang des Kandidaten, das ist behoben), und die Spalte „Bearbeitungsgebühren-Code“ liest das Feld Bearbeitungsgebühren-Code des Materials (siehe den Abschnitt „Kosten und Bearbeitung“ unter Materialsuche in diesem Leitfaden). Nach einer Aktualisierung und bevor das Nachtragen der Bestandsmaterialien gelaufen ist, greifen diese zwei Spalten für noch nicht nachgetragene Datensätze auf das Parameter-JSON zurück (das alte Verhalten) und lesen danach die neuen Felder; die Spalte „Gesamtkosten“ schreibt immer den ursprünglichen Wert, nie die neu berechneten Gesamtkosten.',
            },
            {
              type: 'note',
              text: 'Downloads werden zusammen mit Uploads und Prüfungen auditiert. Verlangt der Kunde eine Freigabe vor der Lieferung, bleiben Export und Download gesperrt, bis die Freigabe erteilt ist.',
            },
          ],
        },
        {
          id: 'ug-queue',
          title: '2.5 Prüfwarteschlange',
          blocks: [
            {
              type: 'para',
              text: 'Jede BOM, deren Konvertierung abgeschlossen ist, wartet in der Prüfwarteschlange auf die manuelle Prüfung; eine Zeile ist eine BOM. Die Warteschlange beantwortet drei Fragen: welche zuerst, wessen Aufgabe sie ist und ob noch Zeit bleibt.',
            },
            {
              type: 'table',
              head: ['Begriff', 'Bedeutung'],
              rows: [
                [
                  'Offene Zeilen',
                  'Zeilen, die „Zugeordnet“ sind (Kandidaten vorhanden, noch keine Entscheidung) oder „Zu prüfen“ (keine Kandidaten, Material von Hand zuordnen)',
                ],
                ['Offen', 'Mindestens eine offene Zeile bleibt'],
                [
                  'Abgeschlossen',
                  'Wird automatisch festgehalten, in dem Moment, in dem die letzte offene Zeile eine Entscheidung erhält; es gibt keine Schaltfläche „Abschließen“',
                ],
                ['Überfällig', 'Offen, und das Fälligkeitsdatum ist verstrichen (rot angezeigt)'],
                ['Keine Frist', 'Kein Fälligkeitsdatum gesetzt'],
              ],
            },
            {
              type: 'steps',
              items: [
                'Triagieren: Priorität (Normal / Hoch / Dringend), Fälligkeitsdatum und Projekt festlegen; je dringender eine BOM, desto weiter oben steht sie.',
                'Übernehmen oder zuweisen: Mit „Übernehmen“ nehmen Sie eine BOM selbst, mit „Zuweisen“ geben Sie sie an jemand anderen — nur an ein aktives Konto, das manuell prüfen darf und auf diesen Kunden zugreifen kann.',
                'Klicken Sie auf „Öffnen“, um Zeilen auf der BOM-Detailseite einzeln zu bestätigen, oder benutzen Sie „Alle besten Kandidaten bestätigen“.',
                'Sobald die letzte offene Zeile eine Entscheidung erhält, verlässt die BOM die offene Liste von selbst.',
              ],
            },
            {
              type: 'note',
              text: 'Der Bearbeiter kann eine BOM per „Abgeben“ selbst zurück in die Warteschlange geben; Materialingenieure können auch die Übernahme anderer Personen aufheben, aber erst nach einer Bestätigung — die Arbeit der anderen Person kehrt plötzlich in die Warteschlange zurück.',
            },
            {
              type: 'para',
              text: 'Die Zahlenkarten oben zeigen die Gesamtlage (offen, überfällig, nicht übernommen, meine offenen Punkte, fällig in 24 Stunden, in den letzten 7 Tagen abgeschlossen); „Auslastung“ summiert die offenen BOMs je Bearbeiter, ein Klick auf einen Namen zeigt nur die BOMs dieser Person. Die Filter stecken in der URL und lassen sich als Lesezeichen speichern.',
            },
            {
              type: 'para',
              text: 'Beim Hochladen einer BOM lassen sich Prüfungs-Priorität, Fälligkeitsdatum der Prüfung und Projekt gleich mit ausfüllen, und die BOM kommt nach Abschluss der Konvertierung mit diesen Einstellungen in die Warteschlange. Hat der Kunde eine Prüfungsfrist (im Kundenformular im Backoffice), erhält eine ohne Fälligkeitsdatum hochgeladene BOM nach Abschluss der Zuordnung automatisch ein Fälligkeitsdatum aus dieser Frist.',
            },
            {
              type: 'note',
              text: 'Niemand muss die Fälligkeiten überwachen: Der Bearbeiter wird 24 Stunden vor dem Fälligkeitsdatum erinnert und erneut, sobald es verstrichen ist, siehe den nächsten Abschnitt „Benachrichtigungen und Erinnerungen“.',
            },
          ],
        },
        {
          id: 'ug-notifications',
          title: '2.6 Benachrichtigungen und Erinnerungen',
          blocks: [
            {
              type: 'para',
              text: 'Die Glocke im Seitenkopf ist der Ort der Benachrichtigungen: Sie zeigt die Zahl der ungelesenen Einträge, öffnet die neuesten Erinnerungen, und ein Klick auf eine markiert sie als gelesen und öffnet die BOM, um die es geht. „Alle Benachrichtigungen anzeigen“ öffnet die Benachrichtigungsseite mit den Registerkarten „Alle“ und „Ungelesen“, auf der sich Einträge einzeln oder alle auf einmal als gelesen markieren lassen. Benachrichtigungen sind persönlich: Sie sehen nur Ihre eigenen.',
            },
            {
              type: 'table',
              head: ['Benachrichtigung', 'Wann gesendet', 'An wen', 'E-Mail'],
              rows: [
                [
                  'Prüfung an Sie zugewiesen',
                  'Eine andere Person weist Ihnen eine BOM zu (Selbstübernahme oder Zuweisung an sich selbst zählt nicht)',
                  'Der Bearbeiter',
                  'Ja',
                ],
                [
                  'Prüfung abgegeben',
                  'Eine andere Person gibt eine von Ihnen übernommene BOM zurück in die Warteschlange',
                  'Der bisherige Bearbeiter',
                  'Nein',
                ],
                [
                  'Prüfung bald fällig',
                  'Einmal, innerhalb der 24 Stunden vor dem Fälligkeitsdatum',
                  'Der Bearbeiter; ohne Bearbeiter die Personen, die die Warteschlange betreuen',
                  'Nein',
                ],
                [
                  'Prüfung überfällig',
                  'Die erste Kontrolle nach dem Fälligkeitsdatum, danach einmal täglich',
                  'Wie oben',
                  'Ja',
                ],
                [
                  'Neuer Kommentar zu einer Zeile',
                  'Eine andere Person schreibt unter einer Zeile einer BOM einen Kommentar (interne Notiz oder Frage); eigene zählen nicht',
                  'Der Bearbeiter der BOM',
                  'Nein',
                ],
                [
                  'Sie wurden in einem Kommentar erwähnt',
                  'Eine andere Person kreuzt Sie beim Schreiben eines Kommentars unter „Erwähnen“ an',
                  'Die erwähnte Person',
                  'Ja',
                ],
                [
                  'Eine BOM wartet auf Ihre Freigabe',
                  'Eine BOM, die eine Freigabe vor der Lieferung verlangt, hat die Prüfung abgeschlossen, und ein Freigabeantrag wurde gestellt',
                  'Die berechtigten Freigeber',
                  'Ja',
                ],
                [
                  'Freigabe erteilt / abgelehnt',
                  'Eine zweite Person hat Ihren Freigabeantrag bearbeitet (eine Ablehnung enthält einen Grund)',
                  'Der Antragsteller und der Bearbeiter der BOM',
                  'Nur bei Ablehnung',
                ],
                [
                  'Materialänderungsantrag wartet auf Genehmigung',
                  'Eine andere Person hat einen Materialänderungsantrag gestellt (Material anlegen, ändern, deaktivieren oder ein Duplikat zusammenführen)',
                  'Aktive Konten mit „Materialien: Bearbeiten“, außer dem Antragsteller',
                  'Ja',
                ],
                [
                  'Materialänderungsantrag genehmigt / abgelehnt',
                  'Eine andere Person hat einen von Ihnen gestellten Materialänderungsantrag bearbeitet (eine Ablehnung enthält einen Grund)',
                  'Der Antragsteller',
                  'Nur bei Ablehnung',
                ],
                [
                  'BOM-Konvertierung abgeschlossen / fehlgeschlagen',
                  'Upload, Parsing und automatische Zuordnung abgeschlossen, oder der Import oder die Zuordnung ist fehlgeschlagen (mit dem Fehler)',
                  'Das Konto, das den Upload ausgelöst hat',
                  'Nein',
                ],
                [
                  'BOM-Export abgeschlossen',
                  'Ein asynchroner Export hat die Ergebnisdatei erzeugt',
                  'Das Konto, das den Export ausgelöst hat',
                  'Nein',
                ],
                [
                  'Neue BOM wartet auf Prüfung',
                  'Eine neu importierte BOM hat die Zuordnung abgeschlossen und offene Zeilen',
                  'Prüfer mit der Berechtigung „Prüfung: übernehmen“ oder „Prüfung: triagieren“ im Kundenbereich',
                  'Nein',
                ],
                [
                  'Automatische Synchronisierung abgeschlossen / ein Ziel fehlgeschlagen',
                  'Die automatische Synchronisierung nach der Konvertierung hat die Ergebnisse an alle externen Ziele übermittelt, oder einige Verbindungen sind fehlgeschlagen (mit dem Grund)',
                  'Die Person, die „Automatische Synchronisierung nach Konvertierung“ eingeschaltet hat',
                  'Nein',
                ],
                [
                  'API-Schlüssel-Kontingent fast / vollständig aufgebraucht',
                  'Ein Schlüssel mit täglichem Konvertierungskontingent hat heute den Warnschwellenwert erreicht (standardmäßig 80 % und 100 %); jeder Schwellenwert erinnert einmal täglich',
                  'Das Konto, an das der Schlüssel gebunden ist',
                  'Ja',
                ],
              ],
            },
            {
              type: 'note',
              text: 'Ein Hintergrund-Auftrag prüft einmal pro Stunde. Eine BOM ohne Fälligkeitsdatum wird nie erinnert — triagieren Sie eines, konfigurieren Sie für den Kunden eine Prüfungsfrist oder legen Sie eine Standard-Prüfungsfrist in den Systemeinstellungen fest. Wird das Fälligkeitsdatum beim Triagieren geändert, beginnen die Erinnerungen von vorn.',
            },
            {
              type: 'para',
              text: 'Die Benachrichtigungsseite lässt sich nach Kategorie filtern (Aufträge / Prüfung / Freigabe / Erinnerungen / Offene API), und ihr Kopf zeigt den aktuellen Anbieter der E-Mail-, SMS- und Instant-Messaging-Kanäle (WeCom / DingTalk / Feishu). Personen mit Backoffice-Zugriff können eine IM-Testnachricht senden, um die Erreichbarkeit des Kanals zu prüfen; ist der Kanal nicht vollständig konfiguriert, wird die Testnachricht nicht gesendet, und unter der Schaltfläche steht, was fehlt. E-Mail wird nur für die oben mit „Ja“ markierten Arten gesendet: Ohne SMTP-Konfiguration wird sie still übersprungen, und die In-App-Benachrichtigung kommt trotzdem an. E-Mail wird in der Benachrichtigungssprache des eigenen Kontos geschrieben (gewählt auf der Seite „Kontosicherheit“; Chinesisch, wenn nichts gewählt ist) und folgt nicht der Oberflächensprache im Seitenkopf. An Gruppenbots gepushte Nachrichten gehen an eine einzige Gruppe und lassen sich nicht pro Person aufteilen: ein Push pro Sprache unter den benachrichtigten Personen. Benachrichtigungen zu Materialänderungsanträgen öffnen den betreffenden Antrag auf der Seite Materialpflege. Benachrichtigungen sind Erinnerungen, keine Nachweise — wer wann welche BOM wem zugewiesen hat, ist Sache des Audit-Logs.',
            },
          ],
        },
        {
          id: 'ug-review-workbench',
          title: '2.7 Prüf-Workbench',
          blocks: [
            {
              type: 'para',
              text: 'Die Prüfwarteschlange reiht die BOMs auf; die Prüf-Workbench ist der Ort, an dem entschieden wird. Öffnen Sie eine BOM („Öffnen“ in der Warteschlange oder „Prüf-Workbench →“ auf der BOM-Detailseite): Links stehen die Zeilen, rechts die Kandidaten, der Verlauf und die Felder der gewählten Zeile, sodass sich eine ganze BOM abarbeiten lässt, ohne die Tastatur zu verlassen.',
            },
            {
              type: 'table',
              head: ['Taste', 'Was sie bewirkt'],
              rows: [
                ['↑ ↓', 'Vorherige oder nächste Zeile auswählen'],
                ['1 – 9', 'Den n-ten Kandidaten als Entscheidung für diese Zeile bestätigen'],
                [
                  'B',
                  'Manuelle Zuordnung: der Fokus springt ins Suchfeld; tippen und mit Enter absenden',
                ],
                ['R / P / I', 'Ablehnen / zurückstellen / ignorieren'],
                ['O', 'Wieder öffnen: eine Zeile mit Entscheidung kehrt zurück auf offen'],
                [
                  'C',
                  'Kommentar schreiben: der Fokus springt ins Kommentarfeld; Ctrl + Enter veröffentlicht',
                ],
                ['Leertaste', 'Aktuelle Zeile markieren oder Markierung aufheben'],
                ['? / Esc', 'Tastenkürzel-Hilfe / Panel schließen'],
              ],
            },
            {
              type: 'para',
              text: 'Nach dem Bearbeiten einer Zeile springt die Auswahl zur nächsten; bei einem Fehler bleibt sie, und das Zuordnungs-Panel bleibt offen, damit sich die Eingabe korrigieren lässt. Sind mehrere Zeilen markiert, lässt sich eine Entscheidung auf alle anwenden — besten Kandidaten bestätigen / ablehnen / zurückstellen / ignorieren / wieder öffnen — nach einer Bestätigung, die angibt, wie viele Zeilen betroffen sind. „Diesen Stapel rückgängig machen“ am unteren Rand der Seite hängt diese Zeilen an „Wieder öffnen“ an; nichts wird gelöscht.',
            },
            {
              type: 'note',
              text: 'Wieder öffnen ist die sechste Art von Entscheidung: Die Zeile kehrt zurück auf offen, die Bestätigungsmarkierungen ihrer Kandidaten werden gelöscht, und ein erneuter Lauf übernimmt die frühere Entscheidung nicht mehr. Die exportierte Arbeitsmappe hat ein zusätzliches Blatt „Ergebnisse der manuellen Prüfung“; solange Zeilen offen sind, ist der Export ein Entwurf.',
            },
            {
              type: 'para',
              text: 'Um exportierte Spalten und Arbeitsblätter für bestimmte Kunden oder ERP-/MES-Systeme anzupassen, öffnen Sie in der Seitenleiste „Regeln → Exportvorlagen“ für den visuellen Designer (3 einsatzbereite Voreinstellungen, 40 Feldquellen (Lagen-Nr. und Lage kamen in v2.22.0 dazu), Fallbacks und Vorlagenausdrücke, Zeilenstatusfilter, Dateinamen-Token und Live-Vorschau an echten BOMs). Nach dem Speichern wählen Sie eine Vorlage neben „Export erzeugen“ auf der BOM-Detailseite oder in der Prüf-Workbench; ohne Vorlage bleibt das Standardformat mit 30 Spalten erhalten.',
            },
            {
              type: 'para',
              text: 'Jede Zeile kann Kommentare tragen, in zwei Arten: Interne Notizen sehen nur Konten mit der Berechtigung „Prüfung: interne Notizen“; eine „Frage an den Kunden“ sehen alle innerhalb des Kundenbereichs. Ein Kommentar kann auf einen früheren antworten, und Personen lassen sich unter „Erwähnen“ ankreuzen — erwähnte Konten erhalten eine In-App-Benachrichtigung und, wenn E-Mail konfiguriert ist, eine E-Mail mit direktem Link zu dieser Zeile; der Bearbeiter der BOM wird über jeden Kommentar benachrichtigt, den jemand anderes schreibt. Eine Frage lässt sich über „Als gelöst markieren“ erledigen; interne Notizen haben keinen gelösten Zustand.',
            },
            {
              type: 'note',
              text: 'Kommentare hängen nur an: Einmal gesendet, lassen sie sich weder bearbeiten noch löschen — ist etwas falsch, schreiben Sie einen weiteren Kommentar. Eine Zeile mit Kommentaren lässt sich nicht löschen, und ein Import lässt sich nicht zurückrollen, solange die Zeilen, die er erzeugt hat, Kommentare haben.',
            },
            {
              type: 'para',
              text: 'Verlangt der Kunde für Ersatzmaterialien eine verstärkte Prüfung, fragt das Bestätigen eines Ersatzmaterials (ein Kandidat aus Fuzzy-PN-Abgleich, Parameterabgleich, Stufen-Fallback oder Beschreibungs-Schlüsselwörtern) zuerst, was Sie geprüft haben: Ohne Begründung lässt es sich nicht bestätigen, und die Begründung wird im Prüfungseintrag der Zeile aufbewahrt. Die Zeilenliste der Prüf-Workbench markiert Zeilen, deren bester Kandidat ein Ersatzmaterial ist, und hat einen Filter „Ersatzmaterialien“; der Dialog der gesammelten Aktion „Besten Kandidaten bestätigen“ hat ein Feld für die Begründung, und ohne eine bleiben die Ersatzmaterial-Zeilen unberührt, und die Seite meldet, wie viele es waren; auch die Ein-Klick-Aktion „Alle besten Kandidaten bestätigen“ lässt sie liegen. Erlaubt der Kunde Ersatzmaterialien, funktioniert das Bestätigen wie gewohnt.',
            },
            {
              type: 'para',
              text: 'Zeilen, deren bester Kandidat im Gleichstand liegt (ein anderer Kandidat hat denselben Score, aber eine abweichende Spezifikation, zum Beispiel ein 1-%- und ein 5-%-Widerstand), werden nicht für Sie entschieden: Jeder Kandidat der Gruppe im Gleichstand verliert eine Stufe Zuverlässigkeit, und die Begründung weist auf den Gleichstand hin; die Zeilenliste markiert sie „Gleichstand“ und bietet die Ansicht „Gleichstand“; ist eine Zeile ausgewählt, zeigt eine kleine Tabelle über den Kandidaten, in welchen Parametern sich die Kandidaten im Gleichstand unterscheiden, und Sie bestätigen den gewählten wie gewohnt. Gehäuse werden über den Schlüssel verglichen: Schreibweisen, die sich nur in Groß- und Kleinschreibung oder in Bindestrichen und Ähnlichem unterscheiden, sind dasselbe Gehäuse und erscheinen nicht in der Tabelle; wenn die Gehäuse wirklich verschieden sind, zeigt die Tabelle sie ohne diese Schreibunterschiede. Die Details des Zuordnungslaufs zählen die Zeilen mit gleichstandigem bestem Kandidaten und markieren sie je Zeile. „Besten Kandidaten bestätigen“ und „Alle ersten Kandidaten bestätigen“ überspringen diese Zeilen beide, und die Seite meldet, wie viele übrig bleiben, mit einem Link zur Ansicht „Gleichstand“. Vor dem Upgrade abgeschlossene Zuordnungen haben keinen Gleichstand verzeichnet; führen Sie die Zuordnung erneut aus.',
            },
            {
              type: 'para',
              text: 'Hat ein Kunde im Backoffice „Freigabe durch zweite Person vor der Lieferung“ aktiviert, erscheint oben auf der Prüf-Workbench und der BOM-Detailseite eine Vier-Augen-Freigabe-Leiste: Ist die Prüfung abgeschlossen, klickt jemand mit „BOM: manuelle Prüfung“ auf „Freigabe anfordern“, um alle berechtigten Freigeber zu benachrichtigen (aktive Konten mit „Prüfung: Vier-Augen-Freigabe“ im Kundenbereich, weder der Antragsteller noch jemand, der eine Zeile dieser BOM geprüft hat). Das Erzeugen von Exporten und der Download des Konvertierungsergebnisses bleiben gesperrt, bis freigegeben ist; das Ablehnen erfordert einen Grund und erlaubt das erneute Anfordern; jede spätere Änderung einer Entscheidung (einzelne Zeile, Stapel, Rückgängig, Wieder öffnen oder erneutes Zuordnen) macht die Freigabe automatisch ungültig.',
            },
          ],
        },
        {
          id: 'ug-quotations',
          title: '2.8 Angebote (Kosten und Angebotserstellung)',
          blocks: [
            {
              type: 'para',
              text: 'Sobald jede Position einem Material zugeordnet ist, klicken Sie auf der BOM-Detailseite auf „Angebot erstellen“: Es kalkuliert jede Position aus Preistabellen und Wechselkursen, fügt Aufschlag und Steuer des Kunden aus den Angebotskonditionen hinzu und summiert Materialkosten, Marge und Einsparpotenzial. Eine BOM hat jeweils einen Entwurf; nach dem Ausstellen oder der Annahme lässt sich ein neuer Entwurf anlegen.',
            },
            {
              type: 'table',
              head: ['Zuerst vorbereiten', 'Wo zu pflegen', 'Was es ist'],
              rows: [
                [
                  'Preistabellen und Preiseinträge',
                  'Backoffice, „Kosten & Angebote“',
                  'Lieferantenpreise (Einkaufskosten) oder vereinbarte Kundenpreise; eine Währung, ein Gültigkeitszeitraum. Nur aktive Tabellen innerhalb ihres Zeitraums zählen; Einträge können Staffeln und eine Mindestbestellmenge haben',
                ],
                [
                  'Wechselkurse',
                  'Seitenleiste, „Wechselkurse“',
                  'Wie viel Yuan eine Einheit der Fremdwährung wert ist, nach Datum; das Angebot verwendet den letzten Kurs am Kurstag oder davor',
                ],
                [
                  'Angebotskonditionen',
                  'Backoffice, „Angebotskonditionen“',
                  'Je Kunde: Währung, Aufschlag, Steuersatz, Gültigkeit in Tagen, Incoterm, Zahlungsbedingungen, vereinbarte Preistabelle. Ohne Eintrag gelten Standardwerte (CNY, 15 %, 13 %, 30 Tage)',
                ],
              ],
            },
            {
              type: 'para',
              text: 'Bei vielen Preisdaten importieren Sie im Stapel: Wählen Sie in der Datenimport-Leiste über der Liste „Importaufträge“ im Backoffice „Preisdaten-Excel“, klicken Sie auf „Vorlage herunterladen“ und füllen Sie sie aus (drei Blätter — Preistabellen, Preiseinträge, Wechselkurse; nur die benötigten Blätter; ein Material über mehrere Zeilen ist ein Staffelpreis), wählen Sie dann die Datei und klicken Sie auf „Importieren“. Es wird nur neu angelegt, nie geändert: Bereits vorhandene Preistabellen, Einträge und Kurse werden übersprungen und im Ergebnis aufgelistet; der Auftrag zeigt eine Tabelle mit den Zahlen für „Angelegt / Übersprungen / Ungültig“ je Blatt und darunter den Grund für jede nicht importierte Zeile. Sie erfordert sowohl „Datenimport“ als auch „Preise: Bearbeiten“.',
            },
            {
              type: 'table',
              head: ['Kalkulationsergebnis', 'Bedeutung', 'Was zu tun ist'],
              rows: [
                ['Bepreist', 'Ein Lieferantenpreis wurde gefunden; mit Aufschlag verkauft', '—'],
                ['Kundenpreis', 'Zum vereinbarten Preis verkauft, ohne Aufschlag', '—'],
                [
                  'Kein Preis',
                  'Kein gültiger Preis für das Material am Kurstag',
                  'Im Backoffice einen Preiseintrag ergänzen, dann „Neu kalkulieren“',
                ],
                [
                  'Nicht zugeordnet',
                  'Die Position hat weder ein bestätigtes Material noch einen Kandidaten',
                  'Die Prüfung abschließen, dann „Neu kalkulieren“',
                ],
              ],
            },
            {
              type: 'para',
              text: 'Ein Entwurf lässt sich neu kalkulieren (das gesamte Angebot wird aus den aktuellen Preisen und Kursen neu berechnet). Das Ausstellen verlangt zwei Dinge: keine übrig gebliebenen zugeordneten oder nicht zugeordneten Positionen, und eine ausdrückliche Bestätigung „Ausgestellt mit Positionen ohne Preis“, wenn Positionen keinen Preis haben. Die Gültigkeit wird beim Ausstellen aus den Konditionen des Kunden berechnet. Ein ausgestelltes Angebot kann angenommen, abgelehnt oder storniert werden; nach dem Ausstellen ändern sich die Positionen nie mehr.',
            },
            {
              type: 'para',
              text: 'Das Panel „Angebote stapelweise erstellen“ über der Liste zeigt die angebotsfähigen BOMs (Zuordnung abgeschlossen, noch kein Entwurf): Kreuzen Sie einige an und klicken Sie auf „Jetzt Angebote erstellen“; die Angebote werden im Hintergrund erzeugt, Fortschritt und Ergebnis aktualisieren sich im Panel, bis zu 200 pro Lauf. Die Detailseite exportiert drei Dateien: die „Interne Version“ (mit Kosten, Marge und Einsparvorschlägen) und die „Kundenversion“ (nur Verkaufspreise) als Excel sowie die Kundenversion als PDF – die Fassung für den Kunden, mit denselben Inhalten wie die Excel-Kundenversion; Zahlen und Daten folgen der Sprache des Exports. Jeder Export wird aufbewahrt, mit Version und Format gekennzeichnet, und jeder einzelne lässt sich herunterladen.',
            },
            {
              type: 'para',
              text: 'Jede Berechnung eines Angebots (das Anlegen und jedes „Neu kalkulieren“) hinterlässt eine Preisberechnung. Im Tab „Preisberechnungen“ der Detailseite steht jede Berechnung; wählen Sie zwei aus, um sie Zeile für Zeile zu vergleichen: welche Zeilen sich bei Einzelpreis, Kosten, Zeilenbetrag, Menge, Material, Preisquelle oder Preisstatus geändert haben, welche Zeilen hinzugekommen oder entfallen sind und wie weit sich die Summen bewegt haben; „Unterschiede exportieren“ liefert die interne Excel-Arbeitsmappe. Ein vor dieser Funktion angelegtes Angebot bekommt Einträge erst nach einem „Neu kalkulieren“; bereits veröffentlichte alte Angebote haben keine.',
            },
            {
              type: 'para',
              text: 'Wenn eine Platine eine andere verwendet (zum Beispiel eine Zeile in der Stückliste des Gesamtgeräts, die „Netzteil-Baugruppe“ lautet), referenzieren Sie diese Zeile im Panel „Unter-BOMs“ unter dem Titel der BOM-Detailseite auf die Stückliste der anderen Platine (Berechtigung „Daten: pflegen“ erforderlich): Zeile wählen, Unter-BOM wählen, „Referenzieren“ klicken. Vor jeder Auswahlliste steht ein Suchfeld: ohne Eingabe stehen dort die Zeilen der aktuellen Seite und die zuletzt hochgeladenen Unter-BOMs; mit einem Stichwort wird in allen Zeilen dieser Stückliste (Zeilennummer, RefDes, PN, Beschreibung) oder in allen Stücklisten desselben Kunden (Versionsbezeichnung, Projekt) gesucht, und nur die ersten 50 Treffer werden angezeigt. Referenziert werden können nur Stücklisten desselben Kunden, Zyklen werden abgelehnt, und es sind höchstens 10 Ebenen möglich; eingefrorene, gelieferte oder archivierte Stücklisten können nicht geändert werden. Im Angebot werden die Positionen aller Ebenen übergeordnet zuerst aufgeführt, und die Kosten einer Baugruppenzeile werden Ebene für Ebene aus den Positionen ihrer Unter-BOM hochgerechnet (die Positionen einer Unter-BOM wählen ihre Preisstufe nach der Gesamtanzahl, und der Aufschlag wird nur einmal angerechnet); „Nur oberste Ebene“ blendet die unteren Ebenen aus. Eine Unter-BOM muss die Zuordnung abgeschlossen haben, bevor sie kalkuliert werden kann. Die Kundenversion (Excel und PDF) listet nur die oberste Ebene; die interne Excel-Version listet alle Ebenen.',
            },
            {
              type: 'para',
              text: '„Neu parsen“ erzeugt eine neue Stückliste und lässt die ursprüngliche unverändert; die Verweise der Zeilen werden nach erneuter Prüfung nach denselben Regeln auf dieselbe Zeile (gleiches Blatt, gleiche Zeilennummer) der neuen Stückliste übernommen. Ein Verweis, der nicht übernommen werden kann (zum Beispiel weil seine Zeile in der neuen Stückliste fehlt oder sich keiner ihrer Zeilen eindeutig zuordnen lässt), wird mit dem Grund im Abschnitt „Unter-BOM-Verweise“ der Importauftrag-Detailseite aufgelistet und muss auf der neuen Stückliste neu gesetzt werden, wenn er noch gebraucht wird. Beim Hochladen einer neuen Version mit Übernahme der Entscheidungen werden nur die Prüfentscheidungen übernommen, nicht die Verweise.',
            },
            {
              type: 'para',
              text: 'Ein Angebot trägt auch die Bearbeitungsgebühren und die DFM-Prüfung (sie brauchen eine aktive Gebührenbibliothek, siehe Abschnitt 2.9): Die Positionstabelle gewinnt eine Spalte „Gebühr (Stück)“ — die aktive Bibliothek löst sie je Position aus dem bestätigten Material auf (manuelle Zuordnung zuerst, Pauschalaufschlag enthalten); Positionen, die sie nicht auflösen kann, zeigen „Ohne Regel“, und eine Notiz unter der Tabelle nennt die Anzahl. Die Summen gewinnen die Zeilen „Bearbeitungsgebühren“ und „DFM-Anpassungen“, und unter den Positionen listet der Block „Fertigungsprüfung (DFM)“ die getroffenen Prüfungen nach Risiko gruppiert mit ihren Hinweisen, Positionen, Mengen, Anpassungen pro Stück und Zwischensummen auf, überschrieben mit der Bibliotheksversion, gegen die geprüft wurde. Die Exporte folgen: Das interne Excel gewinnt vier Spalten (Gebühr und Anpassung, Einzelpreis und Positionssumme) und zwei Summenzeilen plus ein Blatt „DFM-Prüfung“; das Kunden-Excel gewinnt eine Spalte „Gebühr (Stück)“ und ein Blatt „Fertigungshinweise“ (nur Titel und Hinweise der Prüfungen, ohne interne Kostenzahlen); das Kunden-PDF gewinnt die Gebührenspalte. Vor diesen Ergänzungen erzeugte Angebote öffnen und exportieren sich wie bisher: Gebührenzellen zeigen „—“, Prüfblock und Prüfblatt fehlen.',
            },
            {
              type: 'note',
              text: 'Ein Angebot enthält Kosten und Marge: Zum Ansehen ist die Berechtigung „Angebote: Anzeigen“ nötig, und Anlegen und Ausstellen haben je eine eigene Berechtigung. Stapel und Export hängen am Hintergrund-Worker — läuft nur die App, bleibt das Panel auf „In Bearbeitung“. Hat eine BOM ein Angebot, lässt sich der Import, aus dem sie stammt, nicht zurückrollen.',
            },
          ],
        },
        {
          id: 'ug-fee-library',
          title: '2.9 Bearbeitungsgebühren-Bibliothek und DFM-Prüfung',
          blocks: [
            {
              type: 'para',
              text: 'Die Seite „Bearbeitungsgebühren“ in der Kostengruppe der Seitenleiste pflegt die Gebührenregeln. Jede Version speichert eine Basisgebührentabelle (Gebühren pro Stück nach Prozess und Gehäusefamilie), DFM-Prüfungen (jeweils mit Risikostufe, Hinweis und Anpassung pro Stück), öffentliche Quellen und einen Pauschalaufschlag. Angebote lösen für jede Position einen Gebührenpreis pro Stück gegen die aktive Version auf (manuelle Zuordnung zuerst, Aufschlag enthalten) und prüfen die gesamte BOM gegen die Prüfungen dieser Version; die Anpassungen werden im Angebot je Position addiert. Ohne aktive Version werden Angebote wie bisher kalkuliert, nur ohne Bearbeitungsgebühr und DFM-Anpassung.',
            },
            {
              type: 'table',
              head: ['Status', 'Bedeutung', 'Was möglich ist'],
              rows: [
                ['Entwurf', 'Eine Kopie einer Version, noch nicht veröffentlicht', 'Basisgebühren und Prüfungen als Ganzes ersetzen, Pauschalaufschlag anwenden; veröffentlichen, wenn fertig'],
                ['Aktiv', 'Die Version, die Angebote und DFM-Prüfung derzeit nutzen (nur eine gleichzeitig)', 'Schreibgeschützt. Als Entwurf kopieren, um sie zu ändern'],
                ['Archiviert', 'Eine durch eine neuere ersetzte Version', 'Schreibgeschützt, für die Rückverfolgbarkeit aufbewahrt'],
              ],
            },
            {
              type: 'para',
              text: 'Änderungen folgen „in Entwurf kopieren → bearbeiten → veröffentlichen“: die Schaltfläche „Entwurf aus aktiver Version“ über der Liste oder „Als Entwurf kopieren“ an irgendeiner Version. Ein Entwurf wird als Ganzes bearbeitet — Basisgebühren, Prüfungen und die Versionsnotiz —, und „Pauschaler Aufschlag“ legt einen festen Betrag pro Stück oben auf die Basisgebühren (ein Grund ist Pflicht und bleibt in der Notiz). „Veröffentlichen“ fragt nach: Nach der Veröffentlichung lässt sich diese Version nicht mehr ändern, sie wird die aktive, und die bisher aktive wird automatisch archiviert. Die Schranke: mindestens eine Basisregel. Eine separate „Außerbetriebnahme“ gibt es nicht — die einzige Möglichkeit, wie eine aktive Version abtritt, ist die Veröffentlichung einer neuen Version, die die alte archiviert; um einen Posten zu entfernen, streichen Sie ihn aus einem Entwurf und veröffentlichen.',
            },
            {
              type: 'para',
              text: 'Der Reiter „Code-Zuordnungen“ verknüpft die „Bearbeitungsgebühren-Codes“ der Arbeitsmappe mit Basisregeln: Registrieren Sie die gesehenen Codes (idempotent; bereits registrierte werden übersprungen), und ordnen Sie jeden einer Regel der Basisgebühren der aktiven Version zu, oder wählen Sie „Ohne Treffer bestätigt“. Ein zugeordneter Code wird über seine Regel berechnet, ein nicht zugeordneter wird automatisch über Prozess und Gehäusefamilie aufgelöst, und ein „Ohne Treffer bestätigt“ wird nie automatisch aufgelöst. Nach Änderungen an Zuordnungen ein Angebot neu kalkulieren, damit es die neue Zuordnung übernimmt.',
            },
            {
              type: 'note',
              text: 'Bearbeitungsgebühren und Prüfungen sind Kostendaten: Zum Ansehen ist die Berechtigung „Bearbeitungsgebühren: ansehen“ nötig, für Entwürfe, Veröffentlichung und Zuordnungen „Bearbeitungsgebühren: bearbeiten“. Von den eingebauten Rollen besitzen Administratoren und Ingenieure beide, schreibgeschützte Auditoren nur das Ansehen, und normale Benutzer keine (sie bekommen auch keinen Seitenleisten-Einstieg). seed:demo erzeugt für die Demo-Bibliothek eine aktive Version „Basis + 0,30 CNY pro Stück“; die Beträge sind von der Entwicklung gewählte Größenordnungen, keine echten Angebote, und ein erneuter Demo-Seed baut sie nicht wieder auf.',
            },
          ],
        },
        {
          id: 'ug-deliveries',
          title: '2.10 Lieferpakete, Berichte und geplante Berichte',
          blocks: [
            {
              type: 'para',
              text: 'Um das Ergebnis an einen Kunden zu übergeben, gibt es mehr als die konvertierte BOM selbst: Die Werkzeugleiste der BOM-Detailseite erzeugt ein Lieferpaket (erfordert „BOM: exportieren“). Es erzeugt eine Excel-Arbeitsmappe mit drei Blättern, und jede Erzeugung fügt dem Lieferregister eine Zeile hinzu. Die Berichtsseite und die Beschriftungen dieser Liefer-Schaltflächen folgen der Sprache der Oberfläche. Die Blätter:',
            },
            {
              type: 'table',
              head: ['Blatt', 'Inhalt'],
              rows: [
                [
                  'Lieferergebnis',
                  'Das gelieferte Material jeder Zeile, seine Konfidenzstufe, die manuelle Entscheidung und die Prüfnotiz',
                ],
                [
                  'Bericht zur Zuordnungsqualität',
                  'Regelversion, Gesamtzahl der Zeilen, Zuordnungsquote, Konfidenzstufen und jeder Grund für nicht zugeordnete Zeilen',
                ],
                [
                  'Ohne Zuordnung, zu ergänzen',
                  'Zeilen, für die es noch kein Standardmaterial gibt — die Gegenseite ergänzt es oder bearbeitet sie von Hand',
                ],
              ],
            },
            {
              type: 'list',
              items: [
                'Welche Exportvorlage verwendet wird: die in der Vorlagen-Auswahl auf der Detailseite gewählte; ist keine gewählt, gilt „bevorzugte Vorlage des Kunden → standardmäßig aktivierte Vorlage des Kunden → global standardmäßig aktivierte Vorlage → klassisches 30-Spalten-Format“. Dateiname, Blattnamen und Überschriften des Pakets folgen der Sprache der Oberfläche zum Zeitpunkt der Erzeugung.',
                'Verlangt der Kunde eine Freigabe vor der Lieferung und die BOM hat sie noch nicht erhalten, wird das Erzeugen eines Lieferpakets abgelehnt — die Freigabe lässt sich nicht umgehen.',
                'Nach der Erzeugung trägt der Register-Eintrag den Status Erzeugt; „Als geliefert markieren“ in der Lebenszyklusleiste der Detailseite markiert die BOM als geliefert. Die Erzeugung selbst wird auditiert und sendet das ausgehende Ereignis delivery.created (per Webhook abonnierte Systeme empfangen es).',
                'Eine gelieferte oder eingefrorene BOM lässt sich weiterhin exportieren und als Lieferpaket packen: gesperrt sind schreibende Operationen, die das Ergebnis ändern, etwa Prüfung und erneutes Zuordnen.',
              ],
            },
            {
              type: 'para',
              text: '„Workbench → Berichte und Lieferregister“ in der Seitenleiste beantwortet zwei Fragen: wie die letzten Konvertierungen liefen und welche BOMs geliefert wurden und wo die Pakete sind. Das Zeitfenster oben (letzte 7 / 30 / 90 / 365 Tage) gilt für die ersten vier Registerkarten (die Wahrheitstabellen-Prüfung sieht sich die letzte Zuordnung jedes BOM an und ignoriert das Zeitfenster); die Daten decken nur den eigenen Kundenbereich ab, und ein Konto ohne Kunden sieht nichts als Nullen.',
            },
            {
              type: 'table',
              head: ['Registerkarte', 'Was sie zeigt'],
              rows: [
                [
                  'Betriebskennzahlen',
                  'Eine Tages-Tabelle der Konvertierungen und der Zuordnungsquote; der durchschnittliche Prüfzyklus (Stunden vom Upload bis zur abgeschlossenen Prüfung) und die SLA-Termintreue',
                ],
                [
                  'Qualität und Vorschläge',
                  'Konfidenzverteilung und manuelle Korrekturquote; die Top 15 der nicht zugeordneten Teilenummern oder Merkmale zum Ergänzen — diese Tabelle von oben nach unten abarbeiten, dann auf den betroffenen BOMs „Zuordnung erneut ausführen“; seit v2.36.0 werden Zuordnungsfehlgründe aus den aktuellen Diagnosedaten der Zeilen in Prüfung im Zeitraum gezählt, und Ergänzungsvorschläge zeigen die Zahl der betroffenen BOMs und den Hauptgrund mit einem Link „In der Materialsuche ansehen“',
                ],
                [
                  'Prüferleistung',
                  'Geprüfte Zeilen je Prüfer, die Verteilung der Entscheidungen und wie oft diese Entscheidungen später überstimmt wurden (nur anhand der jeweils letzten Entscheidung einer Zeile gezählt)',
                ],
                [
                  'Lieferregister',
                  'Eine Zeile je erzeugtem Lieferpaket: Liefernummer, Kunde, Status, Empfänger und Zeitpunkt; das Paket selbst lässt sich herunterladen',
                ],
                [
                  'Wahrheitstabellen-Prüfung',
                  'Zeilen, deren RefDes zur Wahrheitstabelle passt und deren bester Kandidat nicht mit der Wahrheitstabelle übereinstimmt: Art der Abweichung, BOM, Zeile, was die Wahrheitstabelle sagt und bester Kandidat; jede Zeile öffnet die Detailseite des BOM bei dieser Zeile',
                ],
              ],
            },
            {
              type: 'para',
              text: 'Die Wahrheitstabellen-Prüfung arbeitet Kunde für Kunde: Wählen Sie einen Kunden und bei Bedarf einen BOM und eine Art der Abweichung. Jeder nicht archivierte BOM wird bei seiner letzten abgeschlossenen Zuordnung geprüft, mit der Wahrheitstabelle, wie sie gerade ist. Stimmige Zeilen werden nicht aufgeführt. Aufgeführt werden drei Arten von Abweichung: Der Wahrheitseintrag nennt eine Kategorie, und die Kategorie des Materials des besten Kandidaten steht im Konflikt damit; der Eintrag nennt eine Kategorie, aber die Zeile hat keinen Kandidaten; der Eintrag bindet ein erwartetes Material, und der beste Kandidat ist nicht dieses. Die Zeile über der Tabelle nennt die Zahl der geprüften BOMs, der Zeilen mit einem Treffer der Wahrheitstabelle, der stimmigen Zeilen und der nicht prüfbaren Zeilen (das Material des besten Kandidaten hat in der Bibliothek keine Kategorie). „Im BOM öffnen“ in einer Zeile öffnet die Detailseite des BOM bei dieser Zeile. Die Prüfung liest nur die Kandidaten der letzten Zuordnung: Nach dem Hinzufügen oder Ändern von Wahrheitseinträgen zuerst die Zuordnung des BOM erneut ausführen, bevor die Prüfung den Unterschied zeigt.',
            },
            {
              type: 'para',
              text: 'Geplante Berichte senden den Gesamtbericht nach Zeitplan an die Personen, die ihn brauchen: per E-Mail an die Empfänger, optional zusätzlich in einen Instant-Messaging-Kanal. Konfiguriert werden sie im Backoffice (der Link „Geplante Berichte im Backoffice konfigurieren“ oben auf der Berichtsseite); jeder Eintrag hat einen Namen, einen Typ (Betriebskennzahlen / Qualität und Nachbestellung / Prüferdurchsatz / Umfassend — derzeit nur ein Label, gesendet wird immer der vollständige Gesamtbericht), einen Cron-Ausdruck (standardmäßig Montag 09:00, in der Zeitzone des Servers, auf dem der Worker läuft), das Statistikfenster, den Kunden und die Empfänger. Jeder Eintrag hat außerdem eine Berichtssprache, in der die E-Mail und die Zusammenfassung für den Instant-Messaging-Kanal geschrieben werden; sie wird beim Anlegen aus der Sprache der Oberfläche übernommen und kann später im Backoffice geändert werden. Die Aktion „Jetzt ausführen“ in der Zeile eines geplanten Berichts auf der Berichtsseite (sie erfordert „Backoffice öffnen“) führt aus und sendet sofort — der schnellste Weg, nach der ersten Konfiguration zu prüfen, ob die Empfänger erreichbar sind.',
            },
            {
              type: 'note',
              text: 'Der Worker prüft die aktivierten Einträge einmal pro Minute und erstellt die Statistiken als System, ohne Beschränkung auf den Kundenbereich eines Kontos — läuft nur die App ohne Worker, geht nichts heraus; steht der E-Mail-Anbieter noch auf Mock (Repository-Standard), geht ebenfalls nichts wirklich heraus. Die Daten der Tages-Tabelle werden nach UTC gruppiert, eine Konvertierung nach 20:00 Peking-Zeit zählt zum Folgetag.',
            },
          ],
        },
        {
          id: 'ug-integrations',
          title:
            '2.11 Synchronisierung mit externen Systemen (Odoo / Jira / Confluence / Webhooks)',
          blocks: [
            {
              type: 'para',
              text: 'Konvertierte Ergebnisse müssen nicht von Hand in andere Systeme kopiert werden. AutoBOM kann eine konvertierte BOM an drei Orte schreiben und hält jede Synchronisierung in einem Nachvollziehbarkeitsregister fest:',
            },
            {
              type: 'table',
              head: [
                'Externes System',
                'Was geschrieben wird',
                'Bei einer späteren Synchronisierung',
              ],
              rows: [
                [
                  'Odoo (mrp.bom)',
                  'Das Fertigprodukt wird über den Code einer Produktvorlage zugeordnet (fehlende werden angelegt), und die Komponenten werden Zeile für Zeile in die Stücklistenzeilen geschrieben; nicht zugeordnete Zeilen werden nicht geschrieben',
                  'Je Verbindung und BOM gibt es eine Stückliste: beim ersten Mal erstellt, danach direkt aktualisiert, wobei alle Zeilen ersetzt werden',
                ],
                [
                  'Jira',
                  'Die nicht zugeordneten und nachzubestellenden Zeilen werden zu einem Issue zusammengefasst (mit Priorität und direktem Link zur Prüf-Workbench)',
                  'Ein offenes Issue zu dieser BOM wird aktualisiert; ein neues wird erst angelegt, nachdem das alte geschlossen wurde',
                ],
                [
                  'Confluence',
                  'Eine Seite mit dem Qualitätsbericht der Konvertierung und der Tabelle der nicht zugeordneten, nachzubestellenden Positionen',
                  'Beim ersten Veröffentlichen wird die Seite erstellt; spätere Veröffentlichungen derselben BOM fügen derselben Seite Versionen hinzu',
                ],
              ],
            },
            {
              type: 'para',
              text: 'Verbindungen werden von Administratoren konfiguriert: im Integrationsbereich des Backoffice (/admin/integrations) oder in der Sammlung „Integrationsverbindungen“; das Anlegen und Ändern erfordert die Berechtigung „Rollen: Verwalten“. Der Modus „Offline-Mock“ probt nur durch und sendet überhaupt keine Anfrage, „Live“ verbindet sich wirklich mit dem externen System (neue Verbindungen stehen standardmäßig auf Mock); das Feld für die Zugangsdaten nimmt nur den Namen einer Umgebungsvariablen auf — das Secret selbst liegt in der Server-Umgebung, niemals in der Datenbank. Nach dem Konfigurieren testen Sie die Verbindung: Im Mock-Modus antwortet sie mit MOCK OK, im Live-Modus authentifiziert sie sich einmal wirklich, und ein Fehler sagt, ob es an den Zugangsdaten, der Adresse oder dem Netzwerk lag. Die Beschriftungen dieser Schaltflächen im Integrationsbereich folgen der Sprache des Backoffice; die Synchronisierungsleiste folgt der Sprache der Oberfläche.',
            },
            {
              type: 'note',
              text: 'Eine manuelle Synchronisierung sendet ihre Anfragen aus dem App-Prozess, die automatische Synchronisierung läuft im Worker-Prozess: Die Umgebungsvariable der Zugangsdaten muss für App und Worker gesetzt sein, sonst gelingt die manuelle Synchronisierung, während die automatische mit „Umgebungsvariable nicht gesetzt“ fehlschlägt.',
            },
            {
              type: 'para',
              text: 'Hat der Kunde eine aktive Verbindung oder war diese BOM schon einmal synchronisiert, zeigt die BOM-Detailseite eine Leiste „Integration externer Systeme“: eine Schaltfläche je Verbindung („An Odoo übertragen“, „Jira synchronisieren“, „Confluence veröffentlichen“), einen Odoo-CSV-Download und „Alles synchronisieren“ — zu sehen, wenn mehr als eine Verbindung aktiv ist —, das der Reihe nach zu jeder aktiven Verbindung synchronisiert und die Zusammenfassung auf einmal meldet (eine fehlgeschlagene Verbindung stoppt die anderen nicht). Nach einer Synchronisierung erscheint ein Nachvollziehbarkeits-Badge: Er verweist auf den externen Datensatz, sagt, ob er erstellt oder aktualisiert wurde, und trägt eine „Auto“-Markierung, wenn die automatische Synchronisierung ihn geschrieben hat. Diese Schaltflächen sehen nur Konten mit der Berechtigung „BOM: exportieren“ — eine Synchronisierung schreibt BOM-Inhalte aus AutoBOM heraus, darum ist sie wie ein Export geschützt.',
            },
            {
              type: 'para',
              text: 'Ist für eine Verbindung „Automatische Synchronisierung nach Konvertierung“ eingeschaltet, synchronisiert der Worker die Ergebnisse dorthin, sobald eine BOM dieses Kunden die Konvertierung abschließt. Zur Laufzeit werden die Berechtigungen und der Kundenbereich der Person erneut geprüft, die den Schalter betätigt hat: Ist dieses Konto inzwischen deaktiviert oder kann den Kunden nicht mehr sehen, schlägt dieses Ziel fehl. Die Zusammenfassung wird in den Importauftrag zurückgeschrieben (das Synchronisierungs-Panel auf der Auftragsdetailseite), und die Person wird benachrichtigt. Bei einem Fehler „Fehlgeschlagene Verbindungen wiederholen“ auf der Auftragsdetailseite: Nur die fehlgeschlagenen Verbindungen laufen erneut, die erfolgreichen bleiben unberührt.',
            },
            {
              type: 'para',
              text: 'Für das eigene MES oder ERP ist es besser, Ereignisse zu abonnieren: Im Backoffice ein ausgehendes Webhook-Abonnement anlegen (es erfordert die Berechtigung „Rollen: Verwalten“) mit der Callback-URL (sie muss https:// sein und darf keine Intranet-Adresse sein), dem Signatur-Secret und den Ereignissen, optional auf einen Kunden begrenzt. Die Ereignisse umfassen Abschluss und Fehlschlag eines Auftrags, abgeschlossene Exporte, erteilte und abgelehnte Vier-Augen-Freigaben, Lieferung sowie abgeschlossene und fehlgeschlagene externe Synchronisierungen; die Nutzlast trägt eine HMAC-SHA256-Signatur (Header X-AutoBOM-Signature), mit der die Gegenstelle bestätigt, dass die Anfrage wirklich von Ihrem AutoBOM kommt. Fehlgeschlagene Zustellungen werden automatisch wiederholt; jede Zustellung erscheint unter „Letzte Zustellungen“ des Integrationsbereichs, wo fehlgeschlagene einzeln oder gesammelt erneut gesendet werden können. Der Testpush sendet nur an dieses eine Abonnement eine Test-Nutzlast und wird abgelehnt, solange das Abonnement deaktiviert ist. Die Ereignisse werden vom Worker zugestellt.',
            },
            {
              type: 'para',
              text: 'Es kann auch von der Odoo-Seite ausgehen: Klicken Sie im mrp.bom-Formular von Odoo auf „Convert with AutoBOM“, ruft das mitgelieferte Odoo-17/18-Add-on AutoBOM zur Konvertierung auf und schreibt das Ergebnis zurück (zugeordnete Zeilen erhalten das Standardmaterial); Stücklisten mit mehr als 500 Zeilen wechseln automatisch zum asynchronen Endpunkt.',
            },
          ],
        },
        {
          id: 'ug-compare-records',
          title: '2.12 Vergleichseinträge und Entscheidungen',
          blocks: [
            {
              type: 'para',
              text: 'Jede Entscheidung, die auf den drei Vergleichsseiten (siehe 2.3) getroffen wird, wird als Vergleichseintrag gesichert: zwei Versionen, ein BOM vor und nach der Konvertierung oder zwei hochgeladene Dateien. Nur ansehen legt nichts an; der Eintrag wird mit der ersten Entscheidung angelegt (die Übernahme en Bloc im Versionsvergleich zählt mit), und für ein und dasselbe Paar von Versionen (oder ein und dieselbe BOM) gibt es höchstens einen Eintrag in Arbeit. Der Eintrag enthält beide Eingaben, die Zusammenfassung von damals und jede Entscheidung; Entscheidungen werden nur ergänzt, nie umgeschrieben — wer es anders will, ergänzt einen Eintrag.',
            },
            {
              type: 'list',
              items: [
                'Über der Tabelle erscheint eine Statusleiste: In Arbeit / Finalisiert, entschieden / zu entscheiden, wie viele noch offen sind, und „Finalisieren“; das „Entscheidungsprotokoll“ unten auf der Seite listet jede Entscheidung (Entscheidung, Art des Unterschieds, welche Zeile, welche Prüfentscheidung geschrieben wurde, wer und wann), und die neueste zeilenweise Entscheidung hat „Diese Entscheidung zurücknehmen“. Nach jeder Entscheidung springt die Auswahl zur nächsten.',
                'Zurücknehmen: ergänzt einen Eintrag; nichts wird gelöscht. Nur zeilenweise Entscheidungen lassen sich zurücknehmen, und die Prüfentscheidung, die sie geschrieben haben, wird wieder geöffnet, wenn die Zeile seitdem niemand angefasst hat; für eine Übernahme oder eine Stapelverarbeitung eingetragene Entscheidungen lassen sich hier nicht zurücknehmen — ändern Sie sie auf der Prüfseite.',
                'Finalisieren: erst möglich, wenn alles entschieden ist (beim Konvertierungsvergleich, wenn die BOM keine offene Zeile mehr hat). Ein finalisierter Eintrag ist schreibgeschützt — die Entscheidungsschaltflächen verschwinden von der Seite und die Schnittstellen lehnen Änderungen ab; um weiter zu entscheiden, klicken Sie auf „Neuen Eintrag beginnen“, um für dieselben Eingaben einen neuen Eintrag anzulegen.',
                'Erneut öffnen: Die Adressleiste trägt die Kennung des Eintrags, ein Neuladen öffnet denselben (auch einen finalisierten); ohne Kennung sucht die Seite den Eintrag in Arbeit. Versionsvergleich und Konvertierungsvergleich werden mit den aktuellen Daten neu berechnet und die gesicherten Entscheidungen darauf angewendet; haben sich die BOM-Zeilen oder der Matching-Lauf nach dem Anlegen geändert, weist die Statusleiste darauf hin, dass die Entscheidungen den jetzt aktuellen Daten folgen. Zwei hochgeladene Dateien nutzen das gesicherte Ergebnis unverändert.',
                'Liste: „Vergleichseinträge“ in der Seitenleiste listet die Einträge Ihres Datenbereichs, 20 pro Seite, filterbar nach Art (Versionsvergleich, Konvertierungsvergleich, zwei Dateien) und Status (In Arbeit, Finalisiert); „Öffnen“ führt zurück zur zugehörigen Vergleichsseite, auch bei finalisierten Einträgen.',
                'Rechte: Einträge ansehen erfordert die Berechtigung „BOM: Anzeigen“; Entscheidungen im Versionsvergleich und im Konvertierungsvergleich erfordern „BOM: manuelle Prüfung“, Entscheidungen bei zwei hochgeladenen Dateien „BOM: hochladen und konvertieren“. Ein Konto mit nur Anzeigerechten sieht die Einträge, aber keine Entscheidungsschaltflächen.',
              ],
            },
            {
              type: 'note',
              text: 'Die Sammlungen „Vergleichseintrag“ und „Vergleichsentscheidung“ im Backoffice sind schreibgeschützt; Eintrag anlegen, entscheiden, zurücknehmen und finalisieren schreiben jeweils einen Audit-Eintrag (eine Übernahme en Bloc schreibt einen).',
            },
          ],
        },
        {
          id: 'ug-solder',
          title: '2.12 BOM-Lötansicht',
          blocks: [
            {
              type: 'para',
              text: 'Die BOM-Lötansicht ist eine Hilfe für die Lötestufe; der Eintrag sitzt in der Gruppe „Werkbank“ der Seitenleiste. Laden Sie die Bestückungsdateien eines Boards hoch, optional mit einer BOM-Tabelle und einem Board-Umriss als DXF, oder stattdessen eine mit InteractiveHtmlBom exportierte Seite, und die Bauteile werden auf eine interaktive Boardzeichnung gesetzt — die linke Tabelle listet die BOM-Zeilen nach Wert und Footprint gruppiert, rechts ist eine zoombare, umdrehbare Boardansicht, und Sie hacken Zeile für Zeile ab, mit einem Fortschritt je Person. Das Ansehen verlangt die Berechtigung „BOM-Lötansicht: Ansehen“.',
            },
            {
              type: 'steps',
              items: [
                'Füllen Sie im Formular „Neues Lotboard hochladen“ den Titel aus (optional; ohne ihn zählt der Boardname aus den Dateien oder der Seite) und den Kunden (optional).',
                'Wählen Sie die Bestückungsdateien (mehrere auf einmal, zum Beispiel eine pro Seite); legen Sie BOM-Tabelle und DXF-Umriss dazu, wenn Sie sie haben. Ohne Bestückungsdateien können Sie stattdessen eine einzelne mit InteractiveHtmlBom exportierte Seite wählen.',
                'Klicken Sie auf „Board anlegen“: Das Parsen läuft synchron im Request ab (keine Warteschlange), und bei Erfolg landen Sie direkt auf der Boardseite. Nicht erkannte Formate, Dateien über den Grenzen und leere Dateien zeigen ihren Grund im Formular.',
                '„Meine Lotboards“ darunter listet Boards neueste zuerst (Bauteile, Oberseite, Unterseite, Quelle, Kunde), 20 pro Seite; der Titel öffnet die Board-Werkbank.',
              ],
            },
            {
              type: 'table',
              head: ['Eingabe', 'Erforderlich', 'Formate', 'Hinweise'],
              rows: [
                ['Bestückungskoordinaten', 'Erforderlich (oder die ibom-Seite)', 'vier Formate: .txt / .csv / .xlsx / .xlsm', 'Pick-and-Place-Text aus Altium Designer. Der Kopf erkennt die Referenzspalte (Designator / RefDes) und die Koordinatenspalten (Mid X / Center-X / X); der Dateikopf sollte eine Einheitenklärung tragen, und die Layer-Spalte (T, TopLayer, BottomLayer und so weiter) entscheidet die Seite. Zeilen ohne Layer gelten als Oberseite, mit einem Hinweis; auch eine Datei ohne Footprint-Spalte funktioniert (Footprints kommen aus der BOM-Tabelle; ohne BOM werden Bauteile als Platzhalterrahmen gezeichnet, mit einem Hinweis); eine .txt-Datei wird an Leerraum getrennt, und kommagetrennte Inhalte werden als CSV gelesen'],
                ['BOM-Tabelle', 'Optional', 'vier Formate: .csv / .txt / .xlsx / .xlsm', 'Ergänzt Wert, Footprint und Notizen zu jeder Referenz. Eine Designator-Spalte ist notwendig; mehrere Referenzen in einer Zelle und Bereichsangaben wie R1-R5 werden beide gelesen; ohne Mengenspalte zählt die Anzahl der Referenzen'],
                ['Board-Umriss DXF', 'Optional', '.dxf', 'Die Boardform, nur im ASCII-Textformat; die Einheiten folgen $INSUNITS der Datei. Ohne Umriss dient ein Rechteck 3 mm um die Bauteile als Näherung'],
                ['ibom-Exportseite', 'Optional (ersetzt die drei Eingaben oben)', '.html', 'Eine Seite, die jemand anderes mit InteractiveHtmlBom exportiert hat: nur die Boarddaten darin werden genommen, und die Seite selbst wird immer von dieser Site gerendert. Mit Komprimierung gespeicherte Exporte sind nicht lesbar und werden abgelehnt'],
              ],
            },
            {
              type: 'para',
              text: 'Export aus Altium Designer (die Schritte wurden mit der offiziellen Altium-Dokumentation abgeglichen): Öffnen Sie das PCB und rufen Sie File » Assembly Outputs » Generates pick and place files auf; im Dialog Pick and Place Setup stellen Sie Units auf Metric, setzen unter Formats Häkchen bei CSV und/oder Text und aktivieren die Spalten Center-X und Center-Y. Setzen Sie kein Häkchen bei Y-Flip Bottom Side Components (der Option, die die Y-Werte der Unterseite negiert) — die Plattform liest Ober- und Unterseite in einer Koordinatenrichtung, und mit der Option kommen Unterseiten-Bauteile in der Boardansicht vertikal gespiegelt heraus. Für die BOM rufen Sie Reports » Bill of Materials auf und exportieren über Export Options als MS-Excel oder CSV, mit der Designator-Spalte in der Ausgabe. Für den Platinenumriss rufen Sie im PCB-Editor File » Export » DXF/DWG auf (oder fügen in einem OutputJob eine Exportausgabe unter AutoCAD dwg/dxf PCB hinzu) und stellen im Dialog Export to AutoCAD Format auf DXF und Units auf Metric; setzen Sie ein Häkchen bei der Ebene, die den Umriss trägt (üblicherweise eine mechanische Ebene oder die Keep-Out-Ebene). Die Plattform liest eine ASCII-Text-DXF, die Einheiten folgen $INSUNITS in der Datei.',
            },
            {
              type: 'list',
              items: [
                'Linke Tabelle: die Spalten sind Fertig (Kontrollkästchen), Wert, Footprint, Referenzen, Menge und Seite. Die Werkzeugleiste hat das Suchfeld („Wert, Footprint oder Referenz suchen“, ohne Groß-/Kleinschreibung), den Seitenfilter (Beide Seiten / Oberseite / Unterseite), den Lötfilter (Alle / Zu löten / Gelötet) und den Fortschritt (gelötet von allen Referenzen).',
                'Tastatur: ↑ ↓ bewegt die aktuelle Zeile (nach dem Filtern nur zwischen den noch sichtbaren Zeilen); die Leertaste markiert die ganze aktuelle Zeile als gelötet oder nimmt es zurück. Sitzt der Fokus in einem Textfeld, einem Knopf oder einem Kontrollkästchen, wird die Leertaste nicht abgefangen.',
                'Sich gegenseitig finden: ein Klick auf eine Zeile — oder das Hingehen mit der Tastatur — hebt die Gruppe auf dem Board zusammen hervor (Bauteile der anderen Seite auch, sichtbar an ihrem Umriss, wenn das Board sie verdeckt); ein Klick auf ein Bauteil auf dem Board wählt die passende Zeile und scrollt sie in den Blick.',
                'Die „Boardansicht“ rechts ist der InteractiveHtmlBom-Viewer, eingebettet in eine Seite dieser Site: umschalten zwischen Vorderseite / beide / Rückseite (F / FB / B), und das Einstellungsmenü hält dunkles Design, Bestückungsdruck, Pad-Sichtbarkeit und das Speichern eines Bildes bereit; das Design folgt dem Hell-/Dunklschalter im Seitenkopf. Die Ansicht wird aus den Platzierungen erzeugt: Näherungen von Bauteilkörpern und Pads (Pads nur für zweipolige Teile mit erkanntem Größencode), nicht die vollständigen Grafiken aus einer PCB-Konstruktionsdatei.',
                'Teilung und Vollbild: Ein senkrechter Trenner zwischen Tabelle und Boardansicht stellt die Breite der beiden Bereiche ein (25 %–75 %); Doppelklick setzt auf den Standard zurück (Tabelle 46 %), mit Fokus verschieben die Pfeiltasten um je 2 % (mit Umschalt 5 %), Pos1 / Ende springen an die Enden und Eingabe setzt zurück; das Verhältnis wird im Browser gespeichert. Die Schaltfläche „Vollbild“ oben rechts auf der Seite versetzt die ganze Seite in den Vollbildmodus; erneutes Klicken auf „Vollbild beenden“ oder Esc führt zurück.',
                'Hinweise aus dem Import: Befunde des Parsens (fehlende Einheitenklärung, fehlende Layer-Spalte, doppelte Referenzen, Footprints ohne erkennbaren Größencode und so weiter) sind eingeklappt in der Liste „Hinweise aus dem Import“ oben auf der Seite.',
                'Referenzen nur in der BOM: Referenzen, die in der BOM stehen aber in den Platzierungen fehlen, stehen in einer eigenen letzten Zeile (ohne Kontrollkästchen); sie können nicht in die Boardansicht kommen.',
              ],
            },
            {
              type: 'note',
              text: 'Der Fortschritt ist ein Datensatz je Person und je Board: ein Haken oder das Zurücknehmen speichert sofort die ganze Liste, und ein Fehlschlag stellt den alten Zustand wieder her und sagt es. Das eigene Fortschrittslesen und -schreiben braucht nur die Berechtigung „BOM-Lötansicht: Ansehen“.',
            },
            {
              type: 'table',
              head: ['Berechtigung', 'Was sie erlaubt', 'Wer sie unter den Standardrollen hat'],
              rows: [
                ['solder.read (BOM-Lötansicht: Ansehen)', 'Lotboards, Boarddetails, Viewer-Daten und den eigenen Lötfortschritt ansehen (Lesen und Schreiben des Fortschritts brauchen nur diese)', 'Systemadministrator, Materialingenieur, Nur-Lese-Auditor, Benutzer'],
                ['solder.upload (BOM-Lötansicht: Hochladen & Löschen)', 'Pick-and-Place-Dateien, BOM-Tabellen, Boardumrisse oder ibom-Seiten hochladen, um Lotboards anzulegen; eigene Lotboards löschen', 'Systemadministrator, Materialingenieur, Benutzer'],
              ],
            },
            {
              type: 'para',
              text: 'Ein Board zu löschen verlangt die Berechtigung „BOM-Lötansicht: Hochladen & Löschen“ und ist auf selbst angelegte Boards beschränkt (Konten mit dem Datenbereich „alle“ sind die Ausnahme). Das Löschen greift weit: der Lötfortschritt aller Leute auf diesem Board geht mit, während die Originaldateien und die Boarddaten im Objektspeicher bleiben und von der Speicherabstimmung und der Waisen-Rückgewinnung der Datenwartekonsole behandelt werden. Ein Bestätigungsdialog nennt beide Folgen; Anlegen und Löschen eines Boards schreiben jeweils einen Audit-Eintrag.',
            },
            {
              type: 'note',
              text: 'Grenzen: eine Einzeldatei ist auf 10 MB begrenzt, ein Board auf 20.000 Referenzen; die Datei-Dialoge der Bestückungs- und der BOM-Eingabe bieten die vier Formate an, die der Parser liest (.csv / .txt / .xlsx / .xlsm), und das alte .xls-Format wird nicht gelesen. pnpm seed:demo legt für das Testkonto ein fiktives Demo-Board an (ExampleWorks_ControlBoard_R03), damit die Online-Demo zeigen kann, wie die BOM-Lötansicht aussieht.',
            },
          ],
        },
      ],
    },
    {
      id: 'ug-data',
      title: '3. Daten nachschlagen',
      sections: [
        {
          id: 'ug-materials',
          title: '3.1 Materialsuche',
          blocks: [
            {
              type: 'para',
              text: 'Kombinieren Sie ein Stichwort mit Filtern nach Kategorie, Hersteller, Gehäuse und Lebenszyklus. Die Materialseite zeigt den Stammdatensatz, die normalisierten Parameter (in technischer Notation angezeigt, zum Beispiel 1000 R als 1 kΩ) und die PN-Aliase.',
            },
            {
              type: 'steps',
              items: [
                'Geben Sie ein Stichwort ein (Materialcode, Standardname, Hersteller-PN oder Hersteller funktionieren alle).',
                'Grenzen Sie mit Bedingungen zu Kategorie, Hersteller, Gehäuse und Lebenszyklus ein und wenden Sie dann die Filter an.',
                'Klicken Sie auf einen Materialcode, um seine Detailseite mit den Parametern, Aliasen und dem Rest des Stammdatensatzes zu öffnen.',
              ],
            },
            {
              type: 'para',
              text: 'Materialcodes sind AB-Codes (AB gefolgt von Ziffern, zum Beispiel AB00000000001, seit dem 19.12.2026): Beim Import einer Materialbibliothek wird die Materialcode-Spalte automatisch in AB-Codes umgewandelt — ein rein numerischer Code wird links mit Nullen auf 11 Stellen aufgefüllt (mehr als 11 Ziffern werden unverändert hinter AB angehängt); ein Code mit Buchstaben oder Symbolen wird zu einer elfstelligen Zahl beginnend mit AB9, vergeben in der Reihenfolge; ein bereits vorhandener AB-Code bleibt unverändert. Dieselbe Arbeitsmappe erneut zu importieren erzeugt keine neuen Materialien und ändert die Codes nicht; eine Zeile, deren umgewandelter Code mit einem anderen Material kollidieren würde, geht mit ihrem Grund in die Staging-Datensätze dieses Imports und überschreibt nie stillschweigend ein anderes Material. Eine bereits importierte Bibliothek wird bei der Aktualisierung auf diese Version durch eine Migration umgewandelt. Der ursprüngliche Code bleibt nur im internen Feld „ursprünglicher Materialcode“ (legacyCode) des Materialsatzes: Nur Konten mit der Berechtigung „Daten: pflegen“ können ihn im Admin-Panel sehen, und Seiten, Exporte und die offene API geben ihn nie zurück. Die Spalte für das erwartete Material des Wahrheitstabellen-Imports, die manuelle Zuordnung in der Prüf-Workbench und die Materialcode-Spalte des Preisdaten-Imports akzeptieren den neuen wie den ursprünglichen Code, und die Materialsuche findet ein Material auch über seinen ursprünglichen Code.',
            },
            {
              type: 'para',
              text: 'Die Detailseite enthält auch einen Bereich „Kosten und Bearbeitung“: Prozesskategorie, Gehäusefamilie, Bearbeitungsgebühren-Code (Originaltext und normalisierter Schlüssel), Kostenbasis, Einkaufskosten, ursprüngliche Gesamtkosten und Regellisten-Version. Sie werden aus drei Spalten der Arbeitsmappe (Bestückungsart, Bearbeitungsgebühren-Code, Gesamtkosten) berechnet; jeder, der das Material sehen kann, sieht auch diesen Bereich, mit derselben Sichtbarkeit wie die normalisierten Parameter. Ein noch nicht nachgetragener Bestandsdatensatz oder eine Arbeitsmappe ohne diese Spalten zeigt in den leeren Stellen einen Gedankenstrich. Die vier Werte der Kostenbasis: „Kosten gesplittet“ heißt, die Gesamtkosten wurden mit der zu diesem Zeitpunkt gültigen Regelliste aufgeteilt (Gesamtkosten minus Basisgebühr ergibt die Einkaufskosten; der Datensatz hält fest, welche Listenversion und welche Basisregel verwendet wurden); „Keine Regel“ heißt, es gab noch keine Regelliste oder keine Regel passte, und die Einkaufskosten werden vorerst als Gesamtkosten erfasst; „Platzhalter-Gesamtkosten“ und „Keine Gesamtkosten“ werden nicht aufgeteilt und lassen beide Felder leer. Nach einer Aktualisierung müssen die drei Zellen der Bestandsmaterialien (im Parameter-JSON) in die Felder übertragen werden: der Worker läuft 45 Sekunden nach dem Start automatisch einmal, oder führen Sie pnpm materials:backfill-costs auf dem Server aus. Datensätze ohne die drei Zellen werden als „Keine Gesamtkosten“ erfasst und nicht erneut gescannt; ein erneutes Lauf verarbeitet nur den Rest. Nach der Veröffentlichung der Regelliste noch einmal ausführen: die zuvor als „Keine Regel“ erfassten Datensätze werden mit der aktuellen Liste neu aufgeteilt (ein erneutes Lauf unter derselben Listenversion ändert nichts, und Datensätze mit anderen Basen wie „Kosten gesplittet“ bleiben unberührt).',
            },
          ],
        },
        {
          id: 'ug-libraries',
          title: '3.2 Meine Materialbibliotheken',
          blocks: [
            { type: 'para', text: 'Materialdaten sind nach Materialbibliotheken getrennt. Die Systembibliothek wird von der Plattform gepflegt und ist für alle Konten nutzbar; Sie können außerdem eine eigene Bibliothek anlegen, die Materialtabelle Ihres Unternehmens hinein importieren und BOMs gegen sie matchen. Eine selbst angelegte Bibliothek ist nur für Sie und die Konten sichtbar und nutzbar, mit denen Sie sie teilen (außer für Verwaltungsrollen mit Datenbereich „Alle“): Andere Konten sehen weder die Bibliothek noch ihre Materialien und Importaufträge.' },
            {
              type: 'steps',
              items: [
                'Öffnen Sie „Meine Materialbibliotheken“ in der Seitenleiste, tragen Sie unter „Neue Materialbibliothek“ einen Namen (Pflichtfeld, höchstens 60 Zeichen) und eine Beschreibung ein und klicken Sie auf „Anlegen“.',
                'Wählen Sie in dieser Zeile mit „Datei auswählen“ Ihre Materialtabelle (.xlsx oder .xlsm, Kopfzeilen in der ersten Zeile); mit „Vorschau“ sehen Sie zuerst ohne Schreiben, wie viele Materialien hinzukommen oder sich ändern würden, dann klicken Sie auf „Materialien importieren“. Die Liste aktualisiert sich alle 4 Sekunden; sobald der Auftrag fertig ist, ändern sich Materialanzahl und Revision der Zeile und die Statusspalte zeigt „Abgeschlossen“.',
                'Gehen Sie zurück zu „BOM-Konvertierung“ und wählen Sie Ihre Bibliothek unter „Materialbibliothek“ (haben Sie eine, ist die zuletzt geänderte vorausgewählt); die übrigen Schritte bleiben wie sonst.',
              ],
            },
            { type: 'para', text: 'Format der Materialtabelle: nötig sind mindestens eine Spalte für die Materialnummer und eine für den Materialnamen. Hersteller-Teilenummer, Gehäuse, Kategorie und Parameterspalten wie Widerstand, Kapazität, Toleranz, Spannung, Leistung und Induktivität werden alle erkannt, mit chinesischen oder englischen Kopfzeilen (englische Schreibweisen z. B. MaterialCode, Name, ManufacturerPN, Package, Category, Resistance, Capacitance, Tolerance, Voltage, Power, Inductance). Im Zweifel klicken Sie oberhalb der Liste auf „Beispieltabelle herunterladen“ und füllen danach.' },
            { type: 'para', text: 'Anders als die Systembibliothek behält Ihre eigene Bibliothek die Materialnummern aus der Arbeitsmappe; sie werden nicht in AB-Codes umgewandelt. Aktualisiert wird pro Materialnummer: Importiert dieselbe Nummer erneut, wird dieses Material überschrieben (Parameter und Aliase werden aus der neuen Datei neu aufgebaut), während Materialien, die in der Datei nicht vorkommen, unangetastet bleiben. Jedes Konto kann höchstens 20 Bibliotheken anlegen.' },
            { type: 'para', text: 'Ein Match-Lauf sucht genau in einer Bibliothek. Ist Ihre eigene Bibliothek ausgewählt, stammen die Kandidaten dieses BOM nur aus dieser Bibliothek; Materialien der Systembibliothek nehmen nicht teil. Der Lauf protokolliert, welche Bibliothek in welcher Revision verwendet wurde (sichtbar auf der Detailseite des Laufs), und spätere erneute Läufe verwenden standardmäßig die auf dem BOM vermerkte Bibliothek.' },
            { type: 'para', text: 'Jeder erfolgreiche Import und jede Wiederherstellung erfasst eine Revision (neueste zuerst, mit Quelldatei, ausführendem Konto und einer Unterschiedsübersicht: wie viele Materialien neu, geändert, unverändert und entfernt wurden, plus Beispielnummern). Klicken Sie in der Zeile auf „Revisionen“, um sie zu sehen; Konten mit Wiederherstellungsrecht (die Eigentümerin bzw. der Eigentümer, ein Importeur- oder Manager-Mitglied oder eine Rolle mit Datenbereich „Alle“ und „Materialien: Bearbeiten“) können „Diese Revision wiederherstellen“: Sie wird als neue Revision aufgezeichnet (die Nummer steigt erneut, der Verlauf bleibt), und Materialien, Parameter und Aliase werden auf diesen Stand zurückgebracht; Materialien, die nur in der letzten Revision vorhanden sind, werden gelöscht, wenn kein Matching-Kandidat, keine Prüfentscheidung, kein Verwendungsdatensatz, Preis, Angebot, Wahrheitsdatensatz oder Änderungsantrag sie referenziert, sonst werden sie deaktiviert. Mit „Excel exportieren“ in der Zeile laden Sie die Bibliothek als Arbeitsmappe mit denselben Spalten wie das Importformat herunter. „Sicherung und Wiederherstellung“ über der Liste (seit v2.35.0) exportiert alle eigenen privaten Materialbibliotheken als eine JSON-Sicherung oder stellt eine Sicherung als neue private Bibliotheken wieder her (bestehende Bibliotheken werden nie überschrieben, bei gleichem Namen mit anderem Inhalt wird eine Nummer angehängt, dieselbe Sicherung wird nicht doppelt wiederhergestellt; Systembibliothek und mit Ihnen geteilte Bibliotheken sind nicht enthalten). Wiederverwendungsbericht (seit v2.36.0): Klicken Sie in der Zeile auf „Wiederverwendungsbericht“, um zu sehen, wie BOMs die Materialien dieser Bibliothek bestätigt haben — genutzte Materialien / gesamt und Nutzungsrate, betroffene BOMs und Projekte, die am häufigsten wiederverwendeten Materialien und die noch nicht genutzten; die Nutzung wird innerhalb der Kunden gezählt, die dieses Konto sehen kann.' },
            { type: 'para', text: 'Das Testkonto der Online-Demo bringt zwei vorgefertigte private Demo-Bibliotheken mit (häufige Passive sowie Geräte und Schnittstellen, je gut ein Dutzend Beispielmaterialien): Unter „Meine Materialbibliotheken“ sehen Sie private Bibliotheken, Revisionen und eigene Materialnummern, und im Upload-Formular wählen Sie eine Bibliothek für den Abgleich; auch ein lokales `pnpm seed:demo` legt sie an.' },
            { type: 'note', text: 'Eine private Materialbibliothek gehört dem Konto, das sie angelegt hat, und kann als Mitgliedschaft mit anderen Konten geteilt werden: Klicken Sie in der Zeile auf „Mitglieder“ und fügen Sie ein Mitglied per E-Mail oder Benutzername als Leser (nur lesen und abgleichen), Importeur (importiert auch Materialtabellen und stellt Revisionen wieder her) oder Manager (benennt auch um und verwaltet Mitglieder) hinzu; das Entfernen eines Mitglieds nimmt ihm sofort Lese- und Abgleichzugriff. Nur die Eigentümerin bzw. der Eigentümer kann eine Bibliothek löschen. Ohne Freigabe sehen Kolleginnen und Kollegen, die den Kunden in ihrem Bereich haben, das BOM und seine Kandidaten, aber das Material, auf das ein Kandidat verweist, liegt in Ihrer Bibliothek — sie können es nicht lesen (die Materialspalte bleibt leer; die Score-Aufschlüsselung enthält weiterhin Materialnummer und Teilenummer vom Match); damit ein Team einen gemeinsamen Materialdatenbestand nutzt, teilen Sie die Bibliothek mit Mitgliedern oder lassen ihn ein Administrator in die Systembibliothek importieren. Wird eine Bibliothek gelöscht, werden auch ihre Materialien, Parameter und Aliase gelöscht. Eine Bibliothek, deren Materialien von Matching-Kandidaten, Prüfentscheidungen, Preisen oder Wahrheitsdaten referenziert werden, kann nicht gelöscht werden: Benennen Sie sie um oder legen Sie eine neue Bibliothek an und importieren Sie dort. Manuelles Binden im Prüfworkbench, Materialfavoriten und die Verwendungsdaten eines Materials können nur Materialien aus Bibliotheken benennen, die Sie nutzen dürfen (die Systembibliothek, Ihre eigenen und mit Ihnen geteilte Bibliotheken); Änderungsanträge zu Materialien betreffen nur die Systembibliothek.' },
          ],
        },
        {
          id: 'ug-governance',
          title: '3.3 Materialpflege',
          blocks: [
            {
              type: 'para',
              text: 'Je größer die Materialbibliothek wächst, desto mehr Probleme türmen sich auf: Materialien ohne Gehäuse oder Parameter, dieselbe Teilenummer doppelt eingetragen, Kategorien und Hersteller uneinheitlich geschrieben. Die Seite Materialpflege (/materials/governance, geöffnet über „Materialpflege und Kategorien“ auf der Materialsuche) bringt diese vier Arten von Problemen an einen Ort. Zum Ansehen ist die Berechtigung „Materialien: Anzeigen“ nötig; das direkte Zusammenführen von Materialien und das Entscheiden von Änderungsanträgen erfordert „Materialien: Bearbeiten“.',
            },
            {
              type: 'table',
              head: ['Registerkarte', 'Was sie zeigt, was zu tun ist'],
              rows: [
                [
                  'Qualität und fehlende Felder',
                  'Die am häufigsten fehlenden Felder (einzeln gegen die Parametervorlage der Kategorie geprüft) und die Materialien mit den niedrigsten Scores, die zu vervollständigen sind; ein Klick auf einen Materialcode öffnet dessen Detailseite zum Ergänzen der Parameter. Der Score wird beim Lesen der Seite nach der aktuellen Vorlage berechnet — nach einer geänderten Vorlage ist kein erneuter Import nötig',
                ],
                [
                  'Duplikate',
                  'Nach ihrer normalisierten Hersteller-PN gruppierte Materialien: Bildet eine Teilenummer auf mehrere aktive Materialien ab, erscheinen sie als ein Cluster, dessen erste Zeile das Hauptmaterial ist und dessen übrige Duplikate sind. Die Zahl oben ist die Gesamtzahl der Duplikatcluster in der Bibliothek; die Liste fasst nur die 30 größten, tippen Sie also einen Teil einer Hersteller-PN in das Suchfeld, um Ihren Cluster zu erreichen. Eine Duplikat-Zeile hat „In … zusammenführen“ (erfordert „Materialien: Bearbeiten“; zuerst öffnet sich ein Bestätigungsdialog; ohne Freigabeverfahren) und „Zusammenführung anfragen“ (läuft über einen Änderungsantrag, den jemand anderes entscheidet)',
                ],
                [
                  'Kategorienvorlagen und Hersteller',
                  'Der Material-Kategorienbaum (die jeweils wirksame Parametervorlage jeder Ebene; Unterkategorien erben von ihren übergeordneten) und die Hersteller-Stammdaten (Einstufung, Land oder Region, Aliase). Hier nur lesend; anlegen und ändern Sie sie in den Formularen „Materialkategorien“ und „Hersteller“ im Backoffice',
                ],
                [
                  'Änderungsanträge',
                  'Vier Filter — Alle / Ausstehend / Genehmigt / Zurückgewiesen — mit 20 Zeilen pro Seite; jede Zeile nennt das Ziel, die vorgeschlagene Änderung, den Grund und den Antragsteller. In der Spalte der vorgeschlagenen Änderung zeigt ein ausstehender Antrag „aktuell → vorgeschlagen“ und ein genehmigter „vorher → nachher“. Personen mit „Materialien: Bearbeiten“ klicken auf „Genehmigen“ oder „Zurückweisen“, und ein Zurückweisen braucht einen Grund',
                ],
                [
                  'Wiederverwendungsrate',
                  'Die zwanzig am häufigsten wiederverwendeten Materialien (Wiederverwendungen, Projektzahl), die Zahl der nur einmal verwendeten Materialien und die Wiederverwendungsrate je Kunde — Zeilen mit einem Material, das vor dem ersten Import in einem anderen Projekt schon verwendet wurde, geteilt durch die Zeilen mit bestätigtem Material. Die Daten leitet die periodische Synchronisation aus den Prüfentscheidungen ab; eine frisch bestätigte Zeile kann bis zu eine Minute brauchen, um aufzutauchen. Ein Konto mit eingeschränktem Kundenbereich sieht nur die Verwendungsdaten der eigenen Kunden',
                ],
              ],
            },
            {
              type: 'list',
              items: [
                'Nach dem Zusammenführen: Das Hauptmaterial bleibt und ist von jetzt an das einzige aktive; die Duplikate werden nicht gelöscht — sie werden deaktiviert und auf den Lebenszyklus-Status EOL gesetzt, sodass die Kandidaten und Entscheidungen historischer BOMs weiterhin zu ihnen auflösen. Das Zusammenführen schreibt einen Audit-Eintrag.',
                'Die Codes und Teilenummern der Duplikate werden zu Aliasen des Hauptmaterials, und ihre strukturierten Parameter werden übernommen — Werte, die das Hauptmaterial bereits hat, werden nie überschrieben, nur leere Felder werden gefüllt. Ein Zusammenführen lässt sich nicht rückgängig machen, prüfen Sie also vor dem Bestätigen die Zeile des Hauptmaterials.',
              ],
            },
            {
              type: 'steps',
              items: [
                'Für einen Antrag gibt es drei Einstiege: „Neuer Antrag“ oben rechts auf der Registerkarte „Änderungsanträge“; „Änderung anfragen“ und „Deaktivierung anfragen“ im Kopf der Material-Detailseite (der Dialog öffnet sich mit diesem Material und Feldern, die mit den aktuellen Werten vorausgefüllt sind); „Zusammenführung anfragen“ auf einer Duplikat-Zeile der Registerkarte „Duplikate“.',
                'Wählen Sie im Dialog die Antragsart (ein Material anlegen, aktualisieren, deaktivieren oder ein Duplikat zusammenführen), wählen Sie das Zielmaterial (tippen Sie einen Teil eines Codes, eines Namens oder einer Hersteller-PN, um zu suchen), und füllen Sie die zu ändernden Felder und den Grund aus (Pflichtfeld). Eine Aktualisierung reicht nur die Felder ein, die von den aktuellen Werten abweichen.',
                'Nach dem Absenden sind Sie zurück auf der Liste, der neue Antrag steht fixiert oben und ist hervorgehoben; die anderen Konten mit „Materialien: Bearbeiten“ erhalten die Benachrichtigung „Materialänderungsantrag wartet auf Genehmigung“. Beim Absenden wird geprüft: Ein bereits belegter Code, ein ungültiger Wert, eine nicht existierende Verknüpfung oder eine Aktualisierung ohne jede Änderung wird abgelehnt, mit dem Grund im Dialog.',
                'Wer entscheidet, klickt auf einer ausstehenden Zeile auf „Genehmigen“ oder „Zurückweisen“ (ein Zurückweisen braucht einen Grund). Nach der Genehmigung wirkt die Änderung je nach Art: Das Material wird angelegt, das Ziel geändert, es wird deaktiviert und auf EOL gesetzt, oder das Zusammenführen läuft; die Werte der Felder vor der Änderung werden dabei am Antrag und im Audit-Eintrag dieser Entscheidung gespeichert. Der Antragsteller erhält eine Benachrichtigung, deren Link direkt zu diesem Antrag führt.',
              ],
            },
            {
              type: 'note',
              text: 'Regeln: Niemand entscheidet über den eigenen Antrag (Systemadministratoren ausgenommen); ein entschiedener Antrag kann nicht erneut entschieden werden — klicken zwei Personen fast gleichzeitig, wartet die zweite, bis die erste festschreibt, und erhält dann dieselbe „bereits entschieden“-Ablehnung, sodass ein Antrag genau einmal entschieden wird; die Genehmigung und die Datenänderung werden in derselben Transaktion festschrieben. „aktuell → vorgeschlagen“ wird nur bei ausstehenden Anträgen angezeigt; ein genehmigter Antrag zeigt „vorher → nachher“, mit den Werten vor der Änderung, die im Moment der Genehmigung gespeichert wurden (hatte jemand das Feld inzwischen geändert, zählt der Wert zum Zeitpunkt der Genehmigung); zurückgewiesene Anträge und vor dem Upgrade genehmigte Anträge zeigen nur die vorgeschlagenen Werte. Ein zuvor leeres Feld erscheint auf der vorher-Seite als „ — “, und „(geleert)“ auf der vorgeschlagen-Seite bedeutet, dass das Feld geleert werden soll. Ist der Code inzwischen belegt, wurde der Kategorienknoten oder der Hersteller-Datensatz gelöscht oder das Zielmaterial nach dem Absenden gelöscht, wird die Genehmigung abgelehnt: Der Antrag bleibt ausstehend und kann zurückgewiesen werden.',
            },
          ],
        },
        {
          id: 'ug-runs',
          title: '3.4 Zuordnungsläufe',
          blocks: [
            {
              type: 'para',
              text: 'Jeder Zuordnungslauf wird mit Zeilenzahl, Zuordnungsquote, Dauer und der verwendeten Regelversion aufgezeichnet. Die Lauf-Seite zeigt die Verteilung der Top-1-Zuordnungsquellen und den besten Kandidaten jeder Zeile, mit Score und Begründung.',
            },
            {
              type: 'steps',
              items: [
                'Filtern Sie die Läufe nach Status (abgeschlossen / fehlgeschlagen / laufend).',
                'Öffnen Sie einen Lauf, um die Kandidaten jeder Zeile und die Zusammensetzung ihrer Scores zu sehen.',
                'Nach Anpassungen an den Regeln erzeugt „Zuordnung erneut ausführen“ eine neue Runde von Ergebnissen; frühere Läufe bleiben erhalten und lassen sich vergleichen.',
              ],
            },
          ],
        },
        {
          id: 'ug-reuse',
          title: '3.5 Wiederverwendungsrate von Materialien',
          blocks: [
            {
              type: 'para',
              text: 'Die Wiederverwendungsrate beantwortet die Frage, wie viele BOMs ein Material verwenden und ob ein anderes Projekt es zuvor benutzt hat. Bestätigt ein Ingenieur in der Prüfung, dass eine Zeile dieses Material verwendet, zeichnet das System eine Verwendung auf; die Wiederverwendungszahlen und -raten werden aus diesen bestätigten Entscheidungen abgeleitet und niemals direkt vom Import geschrieben. Die Ableitung läuft im Worker einmal pro Minute: eine frisch bestätigte Zeile kann bis zu eine Minute brauchen, um aufzutauchen, und nach dem Widerruf einer Bestätigung (die Zeile wieder geöffnet) zählt sie ebenfalls erst nach bis zu einer Minute nicht mehr mit.',
            },
            {
              type: 'table',
              head: ['Wo zu sehen', 'Was es zeigt'],
              rows: [
                [
                  'Materialsuchliste',
                  'Die Spalte „Wiederverwendungen“ (die Zahl der BOMs, die das Material verwendet haben); ein Klick auf den Kopf sortiert danach, absteigend',
                ],
                [
                  'Der Block „Wiederverwendung“ der Material-Detailseite',
                  'Wiederverwendungen, Projektzahl (eindeutige Kombination aus Kunde und Projektname), erste und letzte Verwendung, und darunter die Projektliste, gruppiert nach Kunde und Projekt; jede Gruppe mit den BOMs, die das Material verwendet haben (bis zu fünf, mit Link in die BOM-Details), neueste Verwendung zuerst, mit Seitenwechsel',
                ],
                [
                  'Die Registerkarte „Wiederverwendungsrate“ der Materialpflege-Seite',
                  'Die zwanzig am häufigsten wiederverwendeten Materialien, die Zahl der nur einmal verwendeten Materialien und die Wiederverwendungsrate je Kunde',
                ],
                [
                  'Die Kennzahlenleiste der BOM-Detailseite',
                  'Die Wiederverwendungsrate dieser einen BOM: die Zeilen mit einem Material, das vor dem ersten Import dieser BOM in einer anderen Kombination aus Kunde und Projekt bereits verwendet wurde, geteilt durch die Zeilen mit bestätigtem Material, als Prozentwert mit einer Dezimalstelle',
                ],
              ],
            },
            {
              type: 'note',
              text: 'Dasselbe Material innerhalb eines Projekts wiederholt zu verwenden zählt nicht — Wiederverwendung heißt, ein anderes Projekt hat es zuerst benutzt. Ein Konto mit eingeschränktem Kundenbereich sieht nur die Verwendungsdaten der eigenen Kunden (Wiederverwendungszahlen, Projektliste und Kundenraten gleichermaßen); die Materialstammdaten selbst sind für jedes Konto mit „Materialien: Anzeigen“ sichtbar. Ein Administrator kann eine Runde der Synchronisation manuell anstoßen (erfordert „Daten: pflegen“).',
            },
          ],
        },
      ],
    },
    {
      id: 'ug-rules',
      title: '4. Regelzentrum',
      sections: [
        {
          id: 'ug-truth',
          title: '4.1 Kunden-Wahrheitstabellen',
          blocks: [
            {
              type: 'para',
              text: 'Eine Wahrheitstabelle ist bestätigte Erfahrung je Kunde: eine Zuordnung von RefDes-Muster zu Kategorie und Gehäuse (bei Kunde Aurora bedeutet zum Beispiel ein RefDes, der mit R beginnt, einen Widerstand). Ein Wahrheitstabellen-Treffer bei der Zuordnung erhöht die Konfidenz der Kategorie und sortiert die Kandidaten neu.',
            },
            {
              type: 'para',
              text: 'Außer bei der Zuordnung wird die Wahrheitstabelle auch dazu benutzt, Zuordnungsergebnisse zu prüfen: Passt ein Wahrheitseintrag zum RefDes einer Zeile, ist der beste Kandidat das, was der Eintrag sagt? Die Registerkarte „Wahrheitstabellen-Prüfung“ von „Berichte und Lieferregister“ prüft die echten Zuordnungen, und die Simulation vor dem Veröffentlichen prüft Baseline und Entwurf (siehe den Abschnitt Regelversionen).',
            },
            {
              type: 'para',
              text: 'Das erwartete Material wird standardmäßig nur zum Prüfen der Ergebnisse verwendet und nimmt nicht an der Zuordnung teil: Trifft ein Wahrheitseintrag auf das RefDes einer Zeile, hebt oder senkt die Zuordnung die Kandidaten weiterhin nur nach der Kategorie des Eintrags, und nur die Prüfung sieht nach, ob der beste Kandidat der Zeile das erwartete Material ist. Der Massenimport kann eine Spalte für das erwartete Material mitbringen (Kopfzeile 期望物料; ohne diese Spalte ändert sich nichts): In die Zelle gehört ein Materialcode oder eine Hersteller-PN, die genau einem Material der Materialbibliothek zugeordnet ist — ein Materialcode wird gefunden, ob er der AB-Code oder der Code von vor der Umwandlung ist. Eine Zeile mit leerer Zelle wird wie bisher importiert, ohne erwartetes Material. Eine Zelle, die kein Material benennt, oder eine PN, die mehreren Materialien zugeordnet ist, sodass nicht erkennbar ist, welches gemeint ist, hält ihre Zeile vom Import fern; der Grund steht auf der Detailseite des Importauftrags unter „Statistik der festgeschriebenen Daten“ (invalid ist die Zahl der nicht geschriebenen Zeilen, und issues führt die ersten 50 Gründe mit ihrer Zeilennummer auf). Soll die Zuordnung das erwartete Material doch verwenden, öffnen Sie „Regeln → Zuordnungsprofile“ in der Seitenleiste und geben für „Score für erwartetes Material aus der Wahrheitstabelle“ einen Wert über 0 ein: Die von der Wahrheitstabelle getroffenen Zeilen erhalten dann das erwartete Material des Eintrags mit diesem Wert als Kandidaten, und es tritt gegen die anderen Kandidaten an; auf den Zeilen, auf denen es vorne liegt, ist die Wahrheitsprüfung keine unabhängige Prüfung mehr.',
            },
            {
              type: 'note',
              text: 'Die Signatur (Kunde|RefDes-Muster|Kategorie|Gehäuse) wird vom System gepflegt. Wahrheitseinträge wirken nur auf spätere Zuordnungen; bestehende Ergebnisse ändern sich nicht.',
            },
            {
              type: 'steps',
              items: [
                'Öffnen Sie „Kunden-Wahrheitstabellen“ und klicken Sie auf den Chip eines Kunden, um die Einträge dieses Kunden zu sehen (die Zahl auf dem Chip ist die Anzahl).',
                'Einen Eintrag hinzufügen: Tragen Sie das RefDes-Muster ein (etwa R\\d+ oder R), die Kategorie (etwa resistor) und optional das Gehäuse.',
                'Bearbeiten Sie eine Zeile direkt, um die Zuordnung zu ändern, und suchen Sie einen Materialcode, um ihn als erwartetes Material zu binden.',
                'Für einen Kunden, der noch nicht im System ist, klicken Sie auf „Neuer Kunde“ (bleibt der Code leer, wird er erzeugt).',
                'Massenimport: Laden Sie eine Wahrheitstabelle als Excel über „Verwaltung → Importaufträge“ hoch (Spalten: Kundenname, RefDes-Muster, Kategorie, Gehäuse, und bei Bedarf eine Spalte für das erwartete Material, siehe unten).',
              ],
            },
          ],
        },
        {
          id: 'ug-regex',
          title: '4.2 Regex-Operatoren',
          blocks: [
            {
              type: 'para',
              text: 'Operatoren normalisieren die vielfältigen Schreibweisen von Spezifikationen zu Standardparametern: 2N2 = 2.2 nF, 22K2 = 22.2 kΩ, 3V3 = 3.3 V, ±1% = Toleranz F. Operatoren gehören zu einer Regelversion und lassen sich aktivieren, deaktivieren und testen.',
            },
            {
              type: 'table',
              head: ['Schlüsselwort im Operatornamen', 'Parametertyp', 'Beispiel'],
              rows: [
                ['电阻 (resistance)', 'Widerstand', '22K2 → 22.2 kΩ'],
                ['容量 (capacitance)', 'Kapazität', '2N2 → 2.2 nF'],
                ['电压 (voltage)', 'Spannung', '3V3 → 3.3 V'],
                ['公差 (tolerance)', 'Toleranz', '±1% → F'],
              ],
            },
            {
              type: 'para',
              text: 'Spannungseinheiten: eine als Wechselspannung geschriebene Spannung (275VAC, AC 220V) wird zu VAC normalisiert, VRRM bleibt erhalten, und alles andere (100V, 100VDC, 3V3) wird zu VDC. Beim Abgleich werden VDC und VRRM als ein Parameter nach Zahlenwert verglichen, VAC ist eine eigene Größe. Einheiten von Kapazität und Induktivität unterscheiden nicht nach Groß- und Kleinschreibung (2.2UF wird erkannt).',
            },
            {
              type: 'note',
              text: 'Operatoren sind nur in Entwurfsversionen bearbeitbar. Eine veröffentlichte oder archivierte Version ist gesperrt; benutzen Sie „In neuen Entwurf kopieren“, um Operatoren zu ändern. Der eingebaute Extraktor deckt die gängigen Formate ab; die Operatoren füllen die Lücken.',
            },
            {
              type: 'steps',
              items: [
                'Beim Anlegen oder Bearbeiten eines Operators aktualisiert sich die „Muster-Vorschau“ unter dem Formular beim Tippen: Sie hebt den Treffer in jeder Beispielzeile hervor, listet die Erfassungsgruppen auf und zeigt, was der Operator beim Import extrahiert.',
                'Der Operator-Typ wird aus dem Schlüsselwort in seinem Namen abgeleitet. Ein Operator ohne Schlüsselwort im Namen gilt als allgemeiner regulärer Ausdruck und wird beim Import übersprungen; Operatoren vom Typ „Gehäuse“ werden derzeit ebenfalls nicht in die Parameterhinweise geschrieben. Die Vorschau markiert beide Fälle.',
                'Beim Speichern läuft eine Laufzeitprüfung über das Muster: Ein regulärer Ausdruck mit starkem Backtracking (zum Beispiel verschachtelte Quantifizierer wie (a+)+) wird abgelehnt.',
              ],
            },
          ],
        },
        {
          id: 'ug-versions',
          title: '4.3 Regelversionen',
          blocks: [
            {
              type: 'para',
              text: 'Regeln (Klassifikation, Operatoren, Gehäuse-Aliase) sind je Version isoliert. Ein Zuordnungslauf liest genau eine veröffentlichte Version, sodass die auf einem Lauf festgehaltene Version immer die Regeln beschreibt, die er benutzt hat.',
            },
            {
              type: 'para',
              text: 'Veröffentlichte und archivierte Versionen und die Regeln in ihnen lassen sich nicht ändern. Um Regeln anzupassen, wählen Sie eine oder mehrere Versionen und klicken auf „In neuen Entwurf kopieren“ (bei mehreren „Andere Versionen zusammenführen…“), um einen neuen Entwurf zu erzeugen, ändern Sie den Entwurf und veröffentlichen ihn. Veröffentlicht werden kann ein Entwurf nur, wenn er alle drei Arten von Regeln enthält — Klassifikation, Gehäuse und Operatoren; andernfalls wird der Grund unter dem Versionscode angezeigt.',
            },
            {
              type: 'table',
              head: ['Status', 'Bedeutung'],
              rows: [
                [
                  'Entwurf',
                  'Bearbeitbar; vor der Veröffentlichung kann eine Simulation ihre Wirkung mit der gerade eingesetzten Version vergleichen. Veröffentlicht werden kann sie nur, wenn sie Klassifikations-, Gehäuse- und Operator-Regeln enthält; andernfalls wird der Grund unter dem Versionscode angezeigt.',
                ],
                [
                  'Veröffentlicht',
                  'Gesperrt. Die zuletzt veröffentlichte Version verwenden neue Konvertierungen; ältere veröffentlichte Versionen bleiben zur Nachvollziehbarkeit verfügbar.',
                ],
                [
                  'Archiviert',
                  'Ausgemustert. Sie wird nicht mehr benutzt und kann nicht bearbeitet werden; sie bleibt für die Geschichte der Zuordnungsläufe erhalten, und ihre Regeln lassen sich per Kopie in einen neuen Entwurf weiterverwenden.',
                ],
              ],
            },
            {
              type: 'steps',
              items: [
                'Wählen Sie eine oder mehrere Versionen aus und klicken Sie auf „In neuen Entwurf kopieren“ (bzw. „Andere Versionen zusammenführen…“), um einen neuen Entwurf zu erzeugen, der ihre Regeln vereint.',
                'Passen Sie die Operatoren in der Entwurfsversion an.',
                'Veröffentlichen Sie den Entwurf. Das erfordert die Berechtigung „Regelversionen: Kopieren, Zusammenführen, Veröffentlichen, Archivieren“ (unter den voreingestellten Rollen hat sie nur der Systemadministrator).',
                'Archivieren Sie die zuvor veröffentlichte Version, wenn sie nicht mehr gebraucht wird.',
              ],
            },
            {
              type: 'para',
              text: 'Vor dem Veröffentlichen simulieren: Um zu wissen, ob ein Entwurf die Zuordnungsquote hebt oder senkt und welche Zeilen sich ändern, klicken Sie auf der Seite der Entwurfsversion auf „Simulation starten“ (dazu ist die Berechtigung „Regelversionen: Kopieren, Zusammenführen, Veröffentlichen, Archivieren“ nötig; die Schaltfläche ist ausgegraut, wenn es keine veröffentlichte Version zum Vergleichen oder keinen vergleichbaren BOM gibt). Wählen Sie im Dialog die Baseline (leer lassen für die gerade eingesetzte Version) und die Stichproben: die feste Stichprobenliste, die ein Administrator in den Systemeinstellungen festgelegt hat (wenn sie gesetzt ist, akzeptiert das Gate nur Simulationen damit), die drei neuesten BOMs, auf die Sie zugreifen können, oder selbst angekreuzte BOMs („BOMs auswählen“, höchstens 20). Die Berechnung läuft im Hintergrund, jede Zeile mit beiden Versionen, und nur lesend: Es werden keine Kandidaten geschrieben, kein Zuordnungsergebnis verändert und keine bereits getroffene Prüfentscheidung angefasst. Am Ende zeigt der Dialog die Zuordnungsquote beider Seiten und die Änderung, die Zahl der Zeilen je Art von Unterschied (neuer Treffer, verlorener Treffer, bester Kandidat geändert, Score geändert, unverändert), das Gate-Ergebnis und bei Unterschieden den Link „Zeilenunterschiede“; jede Zeile dort führt zurück zu ihrem BOM. Der Dialog prüft beide Seiten außerdem mit den Wahrheitstabellen der Stichprobenkunden: wie viele Zeilen die Wahrheitstabelle trifft und wie viele davon sich prüfen lassen, und für Baseline und Entwurf je wie viele Zeilen stimmen, einen Kategoriekonflikt haben, keinen Kandidaten haben, als bester Kandidat nicht das erwartete Material haben oder nicht prüfbar sind. Die ersten 50 abweichenden Zeilen sind aufgelistet (Zeilennummer, RefDes, was der Wahrheitseintrag sagt und das Ergebnis beider Seiten), und jede führt zurück zu ihrer Zeile im BOM.',
            },
            {
              type: 'para',
              text: 'Jede Simulation hinterlässt eine „Simulationsaufzeichnung“ (wer, wann, mit welchen BOMs, wie viele Zeilen, die Zuordnungsquote beider Seiten und die Zahl der Zeilen je Art von Unterschied) unter „Simulationen“ in der Gruppe „Regeln“ des Admin-Panels; die Zeilenunterschiede stehen unter „Simulations-Zeilenunterschiede“, gefiltert nach Aufzeichnung; alle Zeilen, die mit der Wahrheitstabelle nicht übereinstimmen, stehen dort ebenfalls, mit der Art „Wahrheitstabellen-Abweichung“, und die Zeilennummer jeder Zeile dort führt zurück zu ihrer Zeile im BOM. Die Aktionsleiste der Entwurfsversion zeigt das Ergebnis der letzten Simulation und ob sie noch zählt. Zwei Obergrenzen: Eine Simulation vergleicht höchstens 5.000 Zeilen, weitere Zeilen werden nicht verglichen (der Dialog sagt es); behalten werden höchstens die 2.000 gravierendsten Zeilenunterschiede und höchstens 2.000 Zeilen, die mit der Wahrheitstabelle nicht übereinstimmen, während die genauen Zahlen je Art auf der Aufzeichnung bleiben. Rechnen Sie mit etwa 17 ms pro Zeile: einige hundert Zeilen dauern Sekunden, die Grenze von 5.000 Zeilen etwa eineinhalb Minuten. Die Simulation deckt nur den Schritt der Zuordnung: Regex-Operatoren wirken beim Import, nach einer Änderung an Operatoren im Entwurf also zuerst die Stichproben neu importieren. Außerdem kann eine Version, die unverändert in einen Entwurf kopiert wurde, bei der Simulation auf wenigen Zeilen „Score geändert“ zeigen: Hält dieselbe Priorität mehrere Klassifikationsregeln mit unterschiedlichen Ausgabekategorien, hängt davon, welche zuerst greift, von der Reihenfolge der Regeln in der Datenbank ab, und die ändert sich beim Kopieren.',
            },
            {
              type: 'para',
              text: 'Simulations-Gate: Ein Administrator kann es in den Systemeinstellungen des Admin-Panels einschalten („Simulations-Gate vor der Veröffentlichung einer Regelversion prüfen“, standardmäßig aus) und den erlaubten Rückgang festlegen („Maximal erlaubter Rückgang der Zuordnungsquote (Prozentpunkte)“, standardmäßig 0: jeder Rückgang blockiert). Ist das Gate an, verlangt die Veröffentlichung eine Simulation, die noch zählt: Die Regeln des Entwurfs wurden danach nicht geändert, ihre Baseline ist die gerade eingesetzte Version, und wenn eine feste Stichprobenliste gesetzt ist, wurde sie damit gemacht. Passt das nicht, sagt die Seite des Entwurfs, dass eine neue Simulation nötig ist. Scheitert das Gate, bleibt „Veröffentlichen“ klickbar, und der Bestätigungsdialog sagt, woran es hakt (die Zuordnungsquote beider Seiten, wie viele Zeilen ihren Treffer verloren haben); wer sicher ist, schreibt eine Begründung (mindestens 5 Zeichen) und geht darüber hinweg. Begründung, die Simulation, auf der sie beruht, und das Hinweggehen werden auf der Version gespeichert und ins Prüfprotokoll geschrieben.',
            },
            {
              type: 'note',
              text: 'Einzelne Importe von Alt-Regeldateien lassen sich nicht für sich veröffentlichen; führen Sie sie zuerst in einem Entwurf zusammen. Veröffentlichen und Archivieren erfordern die Berechtigung „Regelversionen: Kopieren, Zusammenführen, Veröffentlichen, Archivieren“ und werden auditiert. Welche Berechtigungen eine Rolle gewährt, konfiguriert ein Systemadministrator unter „Rollen“ im Backoffice.',
            },
          ],
        },
        {
          id: 'ug-my-rules',
          title: '4.4 Meine Regex-Regeln',
          blocks: [
            {
              type: 'para',
              text: 'Neben der gemeinsamen Operatorbibliothek kann jeder Benutzer persönliche Regex-Regeln pflegen und die Kunden benennen, für die sie gelten. Lädt dieser Benutzer eine BOM für einen dieser Kunden hoch, laufen die Regeln während des Parsens, vor den gemeinsamen Operatoren: Sobald die eingebaute Extraktion einen Parameter verfehlt, werden zuerst die hier für diesen Kunden geschriebenen Regeln versucht.',
            },
            {
              type: 'steps',
              items: [
                'Öffnen Sie „Regeln → Meine Regex-Regeln“ und klicken Sie auf „Neue Regel“.',
                'Geben Sie einen Namen ein, der ein Parametertyp-Schlüsselwort enthält (zum Beispiel 工作温度范围), dazu das Muster und die Flags.',
                'Fügen Sie in die „Muster-Vorschau“ einige Beschreibungen aus einer BOM ein (eine pro Zeile) und prüfen Sie den getroffenen Text und den Wert „Beim Import als … extrahiert“.',
                'Klappen Sie „Anwendbare Kunden“ auf und wählen Sie die Kunden. Keine Auswahl bedeutet: jeder Kunde, für den Sie hochladen dürfen.',
                'Gespeicherte Regeln gelten für neue Uploads. Bestehende BOMs übernehmen sie erst nach „Neu parsen“ auf der BOM-Detailseite.',
              ],
            },
            {
              type: 'note',
              text: 'Normale Benutzer wählen nur Kunden innerhalb ihres eigenen Bereichs und können bis zu 50 Regeln pflegen. Administratoren und Materialingenieure können auf derselben Seite zu einem anderen Benutzer wechseln und Regeln an dessen Stelle pflegen; Auditoren haben nur Lesezugriff.',
            },
          ],
        },
        {
          id: 'ug-benchmark',
          title: '4.5 Benchmarks und Regelqualität',
          blocks: [
            {
              type: 'para',
              text: 'Die Ansicht „Benchmarks & Regelqualität“ im Backoffice (/admin/benchmark, sie erfordert die Berechtigung „Backoffice öffnen“) bringt „wie gut sind die Regeln“ auf eine Seite:',
            },
            {
              type: 'list',
              items: [
                'Gold-Benchmark: ein gesperrter Satz von Fällen, bei jedem Zuordnungslauf geprüft — das Gate lautet „bestanden“, wenn die Ist-Ergebnisse den Soll-Ergebnissen entsprechen und die Zuordnungsquote nicht unter der gesperrten Baseline liegt, sonst „nicht bestanden“. Sehen Sie zuerst hier nach, bevor Sie Regeln anfassen.',
                'Konfidenzstufen und Gründe für nicht zugeordnete Zeilen der letzten 15 Zuordnungsläufe: wie viele Zeilen hohe, mittlere und niedrige Konfidenz hatten und wie sich die Gründe verteilen — das sagt, ob das Problem „kein Treffer“ oder „ein Treffer mit wenig Vertrauen“ ist.',
                'Wirksamkeit der Klassifikationsregeln: wie oft jede Regel traf und wie viele ihrer besten Kandidaten von Hand bestätigt und wie viele überstimmt wurden, sortiert nach Überstimmungen. Eine Regel mit hoher Überstimmungsquote passt entweder zu breit oder sortiert in die falsche Kategorie und ist das Erste, was in der nächsten Runde geändert wird. „Überstimmt“ zählt nur die jeweils neueste manuelle Entscheidung einer Zeile: ein Zurückweisen, eine manuelle Zuordnung zu anderem Material oder die Wahl eines anderen Kandidaten zählen alle mit.',
              ],
            },
            {
              type: 'note',
              text: 'Diese Zahlen stammen aus demselben Code wie die Simulation vor der Veröffentlichung und das Benchmark-Gate in der kontinuierlichen Integration.',
            },
          ],
        },
      ],
    },
    {
      id: 'ug-admin',
      title: '5. Verwaltung',
      sections: [
        {
          id: 'ug-admin-jobs',
          title: '5.1 Importaufträge',
          blocks: [
            {
              type: 'para',
              text: 'Die Importaufträge sind im Backoffice aufgelistet (Seitenleiste: „Verwaltung → Importaufträge“): Jeder Auftrag zeigt ein Status-Badge und seinen Fehlergrund, und die Liste lässt sich nach Status, Typ und Zeit filtern; öffnen Sie einen Auftrag, um ihn zu wiederholen. Das Panel „Datenimport“ über der Liste lädt Regel-, Wahrheits-, Material- und Preisdatendateien hoch (für Preisdaten zuerst den Typ wählen, dann erscheint „Vorlage herunterladen“). Ein fehlgeschlagener Auftrag zeigt seinen Fehlergrund oben auf der Detailseite, mit darunter eingeklapptem Stack-Trace.',
            },
            {
              type: 'para',
              text: 'Ein falscher Import lässt sich zurückrollen (erfordert die Berechtigung „Importaufträge: zurückrollen“): Öffnen Sie im Backoffice den Auftrag und klicken Sie unter „Auftragsaktionen“ auf „Diesen Import zurückrollen“. Er löscht die vom Import erstellte BOM samt ihren Zeilen, Zuordnungsdatensätzen und dem Konvertierungsergebnis, oder die vom Import erzeugte Entwurfs-Regelversion. Die Quelldatei bleibt erhalten. Eine BOM mit bereits vorhandenen manuellen Prüfungen lässt sich nicht zurückrollen; Imports von Wahrheitstabellen und der Materialbibliothek aktualisieren bestehende Datensätze und lassen sich nicht zurückrollen, und ein Preisdaten-Import legt nur neu an und ändert nie, lässt sich also ebenfalls nicht zurückrollen (ging die falsche Datei hinein, löschen oder archivieren Sie die Datensätze im Backoffice).',
            },
            {
              type: 'para',
              text: 'Normale Benutzer verfolgen ihre eigenen Uploads unter „Letzte Aufträge“ auf der Seite BOM-Konvertierung und können von dort das Auftragsdetail öffnen. Die vollständige Auftragsliste erfordert „Backoffice öffnen“ und „Importaufträge: Anzeigen“ (bei den voreingestellten Rollen: Systemadministratoren, Materialingenieure und schreibgeschützte Auditoren).',
            },
          ],
        },
        {
          id: 'ug-admin-users',
          title: '5.2 Benutzer und Rollen',
          blocks: [
            {
              type: 'para',
              text: 'Konten mit „Benutzer: Verwalten“ legen Benutzer an, weisen Rollen zu und beschränken einen Benutzer auf bestimmte Kunden. Was eine Rolle tun darf und wie viel Daten sie sieht, bestimmen ihre Berechtigungen und ihr Datenbereich, gepflegt unter „Rollen“ im Backoffice — eine Rolle hinzuzufügen erfordert keine Codeänderung. Ihr eigenes Konto können Sie hier weder deaktivieren noch ändern. Änderungen werden ins Audit-Log geschrieben.',
            },
            {
              type: 'steps',
              items: [
                'Ein Konto mit „Benutzer: Verwalten“ legt im Backoffice unter „Benutzer“ Konten an und weist Rollen zu.',
                'Kreuzen Sie für normale Benutzer die Kunden an, auf die sie zugreifen dürfen (der Kundenbereich steuert, welche BOMs und Materialien sie sehen).',
                'Ein Konto lässt sich jederzeit aktivieren und deaktivieren; niemand kann das eigene Konto deaktivieren oder zurückstufen. Die Berechtigungen der vier voreingestellten Rollen sind unter „Rollen“ im Backoffice aufgelistet.',
              ],
            },
          ],
        },
        {
          id: 'ug-admin-audit',
          title: '5.3 Audit-Logs',
          blocks: [
            {
              type: 'para',
              text: 'Zentrale Operationen werden mit ihrer ausführenden Person aufgezeichnet: Regeländerungen, manuelle Prüfungen, Uploads, Exporte und Downloads, erneutes Zuordnen und Parsen, Wiederholungen und die Benutzerverwaltung. Im Backoffice filtern Sie nach Modul, Aktion, Benutzer und Zeitraum; „System“ listet die Hintergrund-Aufträge. Öffnen Sie einen Eintrag, um die Daten vor und nach der Änderung Feld für Feld zu vergleichen.',
            },
            {
              type: 'note',
              text: 'Audit-Einträge lassen sich nicht ändern oder löschen. Administratoren und Auditoren können sie lesen.',
            },
          ],
        },
        {
          id: 'ug-admin-ops',
          title: '5.4 Systemeinstellungen und Betriebsüberwachung',
          blocks: [
            {
              type: 'para',
              text: '„Systemeinstellungen“ im Backoffice ist die eine, für die ganze Seite geteilte Konfiguration. Jeder, der das Backoffice öffnen kann, kann sie lesen; das Ändern erfordert die Berechtigung „Rollen: Verwalten“ (unter den voreingestellten Rollen nur der Systemadministrator). Jedes Speichern wird auditiert und wirkt sofort: Sitename, Standard-Prüfungsfrist (für Kunden ohne Frist; standardmäßig nicht gesetzt), Aufbewahrung gelesener Benachrichtigungen, ob Selbstregistrierung erlaubt ist, ob das automatische Übernehmen beim Upload erlaubt ist, ob IM-Push aktiviert ist, der Wartungshinweis (wenn ausgefüllt, erscheint er als Banner unter dem Seitenkopf auf jeder Workbench-Seite) und die vier Datenpflege-Einstellungen: die Schonfrist für verwaiste Objekte (standardmäßig 7 Tage), ob die tägliche Wartung verwaiste Objekte automatisch zurückholt (standardmäßig aus) und die Aufbewahrung versendeter Auftrags-Outbox-Zeilen und zugestellter Webhook-Zustellungsprotokolle (standardmäßig 30 und 90 Tage; 0 behält sie für immer).',
            },
            {
              type: 'para',
              text: '„Plattformbetrieb & Diagnose“ auf der Startseite des Backoffice öffnet die Betriebsüberwachung (/admin/ops): App-Version, Migrationszähler, genutzter Speicher und Zustand der Abhängigkeiten; für jede der sechs Warteschlangen (Import, Zuordnung, Export, Angebot, Benachrichtigung, Wartung) die Zahlen für wartend, aktiv, verzögert, abgeschlossen und fehlgeschlagen, dazu zuletzt fehlgeschlagene Aufträge — ein fehlgeschlagener Auftrag lässt sich wiederholen („Importaufträge: wiederholen“) oder entfernen („Daten: pflegen“), und jede Operation wird auditiert; Speicher je Dateityp; Node- und PostgreSQL-Versionen, Redis- und Objektspeicher-Konnektivität sowie die zuletzt ausgeführten Migrationen. Das Panel „Kapazität und Multi-Instanz“ der Betriebsüberwachung (seit v2.36.0) zeigt das Verbindungslimit der Datenbank und die Verbindungen nach Zustand, die Pools je Prozess und die geschätzte Zahl möglicher Prozesse, Anmeldesitzungen (aktiv / abgelaufen) und Multi-Instanz-Bereitschaftspunkte. Das Panel „Kapazitäts- und Sitzungsverlauf“ der Betriebsüberwachung (seit v2.39.0) zeigt tägliche Kapazitätsaufnahmen der letzten 14 Tage (der Worker prüft nach dem Start alle 5 Minuten und schreibt beim ersten Durchlauf des Tages eine Zeile): Spitzenwerte der Verbindungsauslastung, Spitze abgelaufener Sitzungen, Warnstufe (standardmäßig 80 % Warnung und 95 % kritisch; Schwellenwerte in den Systemeinstellungen) sowie Tageszeilen (aktuelle Verbindungen / Limit, Auslastung in Prozent, Sitzungen gesamt und abgelaufen, passende Prozesse), mit CSV-Export.',
            },
          {
            type: 'para',
            text: 'Die Betriebskonsole enthält außerdem „Anfragefehler anhand der Vorgangsnummer nachschlagen“: Wenn eine API antwortet, dass die Anfrage nicht verarbeitet werden konnte, trägt die Antwort eine Vorgangsnummer (requestId im Antworttext oder der Header x-request-id). Vorgangsnummer eingeben und „Nachschlagen“ anklicken, um zu sehen, welche API es war (Methode und Pfad, ohne die Abfragezeichenfolge), wann, mit welchem Statuscode, mit welcher Meldung und welchem Stacktrace, unter welchem angemeldeten Konto und in welcher App-Version; „Alle Einträge“ öffnet die Anfragefehler-Einträge im Backoffice (Gruppe System, schreibgeschützt). Unter dem Eingabefeld stehen die letzten 20 Einträge, und jede Vorgangsnummer öffnet ihren Eintrag. Die Vorgangsnummer wird ohne Rücksicht auf Groß- und Kleinschreibung gesucht; eine falsch geformte und eine nicht gefundene Nummer bekommen jeweils einen erklärenden Satz. Häufige Gründe, warum nichts gefunden wird: Der Eintrag stammt von vor dem Upgrade auf diese Version, er hat die 90-tägige Aufbewahrungsfrist überschritten, oder die Datenbank war beim Fehler nicht erreichbar, sodass nichts gespeichert wurde — im Server-Log steht der Fehler weiterhin unter dieser Nummer. Meldung und Stacktrace des Eintrags sind die Form nach dem Entfernen der Passwörter; Anfragetext, Abfragezeichenfolge und Header werden nicht aufgezeichnet.',
          },
          ],
        },
        {
          id: 'ug-admin-integrations',
          title: '5.5 Integrationsbereich (API-Schlüssel, Webhooks und externe Verbindungen)',
          blocks: [
            {
              type: 'para',
              text: 'Der Integrationsbereich des Backoffice (/admin/integrations) bringt alles nach außen Gerichtete auf eine Seite. Jeder, der das Backoffice öffnen kann, kann ihn lesen; Schlüssel ausstellen und widerrufen und Kontingente ändern erfordert die Berechtigung „Rollen: Verwalten“ (unter den voreingestellten Rollen nur der Systemadministrator), und jede Aktion wird auditiert. Die Beschriftungen des Bereichs folgen der Sprache des Backoffice; die Namen in diesem Abschnitt sind diejenigen, die im deutschen Backoffice angezeigt werden.',
            },
            {
              type: 'table',
              head: ['Bereich', 'Inhalt'],
              rows: [
                [
                  'API-Schlüssel',
                  'Schlüssel für Programme, die die offene API aufrufen. Die Tabelle zeigt nur das Präfix; der vollständige Schlüssel wird nur einmal gezeigt, beim Ausstellen. Das Ausstellen verlangt einen Namen, Bereiche, eine Ratenbegrenzung pro Minute und ein tägliches Konvertierungskontingent, und der Schlüssel lässt sich an ein anderes Konto binden; danach lassen sich das Tageskontingent direkt in der Tabelle anpassen und der Schlüssel widerrufen',
                ],
                [
                  'API-Nutzung',
                  'Tages-Summen der letzten 7 Tage, Anfragen je Endpunkt und eine Aufschlüsselung je Schlüssel; die Spalte „Heute erinnert“ der Schlüsseltabelle listet die Kontingent-Schwellenwerte, zu denen der Schlüsselinhaber heute bereits erinnert wurde. „Letzte 30 Tage exportieren (CSV)“ erfordert die Berechtigung „Backoffice öffnen“',
                ],
                [
                  'Ausgehende Webhook-Abonnements',
                  'Abonnements für Auftragsabschluss, Exportabschluss, externe Synchronisierung und weitere Ereignisse. Der Testpush sendet nur an das getestete Abonnement eine Test-Nutzlast, und die Schaltfläche zeigt sofort, ob er zugestellt wurde; solange das Abonnement deaktiviert ist, wird er abgelehnt',
                ],
                [
                  'Letzte Zustellungen',
                  'Status, HTTP-Statuscode, Versuche und Dauer jeder Zustellung; fehlgeschlagene lassen sich einzeln oder gesammelt erneut senden',
                ],
                [
                  'Externe Systemverbindungen',
                  'Verbindungen zu Odoo PLM / Jira / Confluence. Gespeichert wird nur der Name der Umgebungsvariablen mit den Zugangsdaten, niemals das Secret; der Konnektivitätstest authentifiziert sich im Live-Modus einmal wirklich',
                ],
                [
                  'Bidirektionales Nachvollziehbarkeitsregister',
                  'Zuordnung und Ergebnis jeder Synchronisierung zwischen einer BOM im Haus und einem Datensatz in einem externen System',
                ],
              ],
            },
            {
              type: 'para',
              text: 'Oben auf der Seite gibt es Verweise auf die OpenAPI-Spezifikation, die Verbindungsverwaltung, die Abonnementverwaltung und die Betriebsüberwachung, dazu die Gesundheit der externen Verbindungen der letzten 24 Stunden. Schlüsselinhaber sehen ihre eigene Nutzung unter „Meine API-Nutzung“ auf der Seite Kontosicherheit. Das tägliche Konvertierungskontingent zählt nur die Konvertierungs-Endpunkte: Erreicht die Nutzung die Warnschwellen (standardmäßig 80 % und 100 %), erhält der Inhaber eine In-App-Benachrichtigung und eine E-Mail; ist das Kontingent aufgebraucht, antworten die Konvertierungs-Endpunkte mit 429 („Retry-After“ trägt die Sekunden bis zum Zurücksetzen), und am nächsten Kalendertag ist alles wieder verfügbar.',
            },
          ],
        },
        {
          id: 'ug-admin-maintenance',
          title: '5.6 Datenpflege',
          blocks: [
            {
              type: 'para',
              text: '„Datenpflege“ auf der Startseite des Backoffice gleicht den Objektspeicher mit der Registrierung gespeicherter Dateien ab: eine Speicherübersicht (Anzahl und Bytes der Objekte und der Registrierungseinträge, Zahl der verwaisten und der fehlenden Objekte), und nach „Jetzt abgleichen“ die Statistik je Dateiquelle, die 20 größten verwaisten Objekte sowie die Einträge, deren Objekt fehlt oder deren Größe nicht passt. Beides — Ergebnisse sehen und einen Lauf starten — erfordert die Berechtigung „Daten: pflegen“ (bei den voreingestellten Rollen: Systemadministrator und Materialingenieur).',
            },
            {
              type: 'note',
              text: 'Das Zurückholen verwaister Objekte ist unumkehrbar: Die Schaltfläche erscheint nur, wenn es etwas zurückzuholen gibt, und öffnet einen Bestätigungsdialog, der vor dem Start nennt, wie viele Objekte mit insgesamt wie vielen Bytes gelöscht werden. Gelöscht werden nur Objekte jenseits der Schonfrist, auf die keine gespeicherte Datei verweist. „Jetzt bereinigen“ entfernt nur versendete Auftrags-Outbox-Zeilen, zugestellte Webhook-Zustellungsprotokolle, vor 90 Tagen abgeschlossene Wartungsläufe und Anfragefehler-Einträge, die älter als 90 Tage sind; Audit-Logs, Kandidaten, manuelle Entscheidungen und Importaufträge werden nie bereinigt. Abgelaufene Anmeldesitzungen (nach expires_at) werden im selben Lauf gelöscht (bei Ablauf gelöscht, keine Systemeinstellung).',
            },
            {
              type: 'para',
              text: 'Abgleiche, Rückholungen und Bereinigungen laufen als Hintergrund-Aufträge; die Seite startet sie nur und aktualisiert sich alle 3 Sekunden von selbst, solange Läufe anstehen oder ausgeführt werden. Dazu gibt es täglich um 03:30 einen automatischen Lauf (Abgleich, Rückholung je nach Einstellung, Bereinigung nach Aufbewahrungsfrist), und ein Audit-Eintrag wird nur geschrieben, wenn wirklich etwas gelöscht wurde.',
            },
          ],
        },
      ],
    },
    {
      id: 'ug-ref',
      title: '6. Referenz',
      sections: [
        {
          id: 'ug-faq',
          title: '6.1 Häufige Fragen',
          blocks: [
            {
              type: 'table',
              head: ['Frage', 'Was zu tun ist'],
              rows: [
                [
                  'Eine BOM hat viele Zeilen ohne Kandidaten',
                  'Ordnen Sie Materialien von Hand zu, pflegen Sie die Wahrheitstabelle für den Kunden, oder importieren Sie weitere Gehäuse- und Klassifikationsregeln und veröffentlichen Sie eine neue Version.',
                ],
                [
                  'Eine Konvertierung ist fertig, aber Zeilen sind nicht sichtbar',
                  'Benutzen Sie den Seitenumbruch unter der Tabelle oder den Statusfilter; große BOMs zeigen 100 Zeilen pro Seite.',
                ],
                [
                  'Veröffentlichen ist deaktiviert',
                  'Dem Entwurf fehlt eine der drei Regelarten; der Grund steht unter dem Versionscode. Führen Sie die Version mit einer anderen zusammen, um sie zu vervollständigen.',
                ],
                [
                  'Schaltflächen sind nach dem Veröffentlichen einer Version deaktiviert',
                  'Veröffentlichte Versionen sind gesperrt. Kopieren Sie die Version in einen neuen Entwurf und bearbeiten Sie den Entwurf.',
                ],
                [
                  'Ich kann eine Verwaltungsseite nicht öffnen',
                  'Die Rolle erlaubt es nicht; fragen Sie einen Systemadministrator.',
                ],
                [
                  'Das Passwort war richtig, aber ein weiterer Code wird verlangt',
                  'Das Konto hat die zweistufige Verifizierung aktiv: Geben Sie den 6-stelligen Authenticator-Code oder einen Wiederherstellungscode ein. Ist das Telefon verloren, bitten Sie einen Administrator mit „Benutzer: Verwalten“, sie im Backoffice abzuschalten, siehe „Kontosicherheit“',
                ],
                [
                  '„Bevorzugtes Zuordnungsprofil“ oder „Erfordert verstärkte Prüfung“ scheint keine Wirkung zu haben',
                  'Beide wirken, jedes mit einer Voraussetzung. Das bevorzugte Zuordnungsprofil greift nur, wenn kein Zuordnungsprofil ausdrücklich gegeben ist: Ist eines auf der Upload-Seite gewählt, im Konvertierungsprofil gebunden oder beim erneuten Ausführen gewählt, wird dieses benutzt — damit die Präferenz greift, lassen Sie das Zuordnungsprofil auf „Profil / Standard“. „Erfordert verstärkte Prüfung“ ändert keine Zuordnungsergebnisse; es ändert die Prüfung: Das Bestätigen eines Ersatzmaterials verlangt zuerst eine schriftliche Begründung, und Sammel- oder Ein-Klick-Bestätigungen ohne Begründung lassen die Ersatzmaterial-Zeilen für die zeilenweise Bearbeitung offen. Damit Ersatzmaterialien gar nicht erst vorgeschlagen werden, benutzen Sie „Strikte Hersteller-PN“',
                ],
                [
                  'Die BOM-Detailseite hat keine Schaltflächen „An Odoo übertragen“ oder „Jira synchronisieren“',
                  'Der Kunde hat keine aktive externe Verbindung, oder dem Konto fehlt die Berechtigung „BOM: exportieren“ (dann sind nur die vorhandenen Nachvollziehbarkeits-Badges zu sehen)',
                ],
                [
                  'Die automatische Synchronisierung ist nicht gelaufen',
                  'Prüfen Sie, ob „Automatische Synchronisierung nach Konvertierung“ für die Verbindung eingeschaltet ist, die Verbindung aktiv ist und der Worker läuft; das Ergebnis steht auf dem Synchronisierungs-Panel der Auftragsdetailseite',
                ],
                [
                  'Der geplante Bericht wurde zur geplanten Zeit nicht gesendet',
                  'Prüfen Sie zuerst, ob der Worker läuft (geplante Berichte werden vom Worker gesendet), dann, ob der E-Mail-Anbieter noch auf Mock steht',
                ],
                [
                  'Die Berichte zeigen nichts als Nullen',
                  'Das Konto hat keinen Kundenbereich, oder im Zeitfenster gibt es wirklich keine Daten; versuchen Sie ein größeres Zeitfenster',
                ],
                [
                  'Die Daten der Tages-Tabelle gehen um einen Tag daneben',
                  'Daten werden nach UTC gruppiert, eine Konvertierung nach 20:00 Peking-Zeit zählt also zum Folgetag',
                ],
                [
                  'Ich möchte einen Materialänderungsantrag stellen',
                  '„Neuer Antrag“ auf der Registerkarte „Änderungsanträge“ der Seite Materialpflege, oder „Änderung anfragen“ / „Deaktivierung anfragen“ im Kopf der Material-Detailseite; eine andere Person mit „Materialien: Bearbeiten“ entscheidet darüber',
                ],
                [
                  '„Vorher“ eines genehmigten Änderungsantrags ist nicht das, was beim Absenden zu sehen war',
                  '„Vorher“ ist der Wert des Materials im Moment der Genehmigung: Hat jemand das Feld inzwischen direkt geändert (oder wurde ein anderer Antrag zuerst genehmigt), wird der geänderte Wert gespeichert. Vor dem Upgrade genehmigte Anträge haben die Werte vor der Änderung nicht gespeichert und zeigen nur die vorgeschlagenen Werte; die früheren Werte finden Sie im Audit-Log des Materials',
                ],
                [
                  'Ein API-Aufruf liefert 429',
                  'Die Ratenbegrenzung pro Minute oder das tägliche Konvertierungskontingent des Schlüssels war erschöpft: versuchen Sie es später erneut (das Tageskontingent setzt mit dem Kalendertag der Statistik-Zeitzone zurück); bitten Sie einen Administrator, das Kontingent im Integrationsbereich zu erhöhen',
                ],
                [
                  'Lässt sich eine zusammengeführte oder aufgeteilte BOM neu parsen',
                  'Nein: Sie hat keine eigene Quelldatei. Für die Nachvollziehbarkeit sehen Sie sich die Herkunftsangaben an, die die neue BOM mitführt',
                ],
              ],
            },
          ],
        },
        {
          id: 'ug-glossary',
          title: '6.2 Glossar',
          blocks: [
            {
              type: 'table',
              head: ['Begriff', 'Bedeutung'],
              rows: [
                ['BOM', 'Stückliste: die vom Kunden gelieferte Teileliste.'],
                ['Kandidat', 'Ein aus der Bibliothek für eine BOM-Zeile vorgeschlagenes Material.'],
                [
                  'Manuelle Prüfung',
                  'Ein Ingenieur bestätigt das Material einer Zeile, weist es zurück oder ordnet es zu.',
                ],
                [
                  'Regelversion',
                  'Ein versionierter Satz aus Klassifikationsregeln, Gehäuse-Aliasen und Operatoren.',
                ],
                [
                  'Wahrheitstabelle',
                  'Bestätigte Zuordnungen von RefDes zu Kategorie/Gehäuse je Kunde.',
                ],
                [
                  'Operator',
                  'Ein regulärer Ausdruck, der einen Parameter aus einer Beschreibung extrahiert.',
                ],
                [
                  'Staging',
                  'Die geprüften, aber noch nicht festgeschriebenen Zeilen eines Imports.',
                ],
                ['Audit-Log', 'Nur anhängbares Protokoll davon, wer was wann getan hat.'],
                [
                  'Projekt',
                  'Eine Gruppe von BOMs unter einem Kunden (ein Modell oder ein Projekt); ein Projekt hat mehrere Revisionen und kann seine neuesten beiden gruppieren, filtern und vergleichen',
                ],
                [
                  'Vier-Augen-Freigabe',
                  'Wenn der Kunde es verlangt, muss eine zweite Person vor der Lieferung freigeben; bis dahin sind Export, Download und Lieferpakete gesperrt',
                ],
                [
                  'Lieferpaket',
                  'Die Arbeitsmappe mit drei Blättern, die auf der BOM-Detailseite erzeugt wird (Lieferergebnis, Bericht zur Zuordnungsqualität, nicht zugeordnete und zu ergänzende Positionen); jede Erzeugung fügt dem Lieferregister eine Zeile hinzu',
                ],
                [
                  'Exportvorlage',
                  'Eine Konfiguration eigener Exportspalten und Arbeitsblätter, gepflegt im visuellen Designer',
                ],
                [
                  'Konvertierungsprofil',
                  'Bündelt ein Importprofil, ein Zuordnungsprofil und eine Exportvorlage, damit sie sich beim Upload mit einem Klick anwenden lassen',
                ],
                [
                  'Webhook',
                  'Die HTTP-Anfrage, die AutoBOM bei einem Ereignis an einen Abonnenten sendet, signiert mit HMAC-SHA256',
                ],
                [
                  'API-Schlüssel',
                  'Die Zugangsdaten für Aufrufe der offenen API, mit Bereichen, einer Ratenbegrenzung pro Minute und einem täglichen Konvertierungskontingent',
                ],
              ],
            },
          ],
        },
      ],
    },
  ],
}
