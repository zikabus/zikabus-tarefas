# Ajustes no projeto Android gerado pelo Capacitor: assinatura fixa, ícone e notificações.
import pathlib, shutil, sys

root = pathlib.Path(sys.argv[1])
extra = pathlib.Path(__file__).parent
app = root / "app"

# Assinatura sempre a mesma: um APK novo instala por cima do antigo sem precisar desinstalar.
shutil.copy(extra / "zikabus.keystore", app / "zikabus.keystore")
g = app / "build.gradle"
t = g.read_text()
t = t.replace("android {", """android {
    signingConfigs {
        debug {
            storeFile file('zikabus.keystore')
            storePassword 'android'
            keyAlias 'zikabus'
            keyPassword 'android'
        }
    }
""", 1)
g.write_text(t)

# Ícone do app.
res = app / "src/main/res"
shutil.rmtree(res / "mipmap-anydpi-v26", ignore_errors=True)
for f in res.glob("mipmap-*/ic_launcher*"):
    f.unlink()
shutil.copytree(extra / "res", res, dirs_exist_ok=True)

# Notificações (só se o arquivo do Firebase para Android estiver no repositório).
gs = extra / "google-services.json"
if gs.exists():
    shutil.copy(gs, app / "google-services.json")
    man = app / "src/main/AndroidManifest.xml"
    m = man.read_text()
    if "POST_NOTIFICATIONS" not in m:
        m = m.replace("</manifest>", '    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />\n</manifest>')
    man.write_text(m)
    print("google-services.json incluído: notificações ligadas")
else:
    print("AVISO: sem google-services.json, o APK sai sem notificações")
