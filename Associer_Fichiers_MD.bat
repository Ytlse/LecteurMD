@echo off
chcp 65001 >nul
echo Association des fichiers .md et .markdown avec LecteurMD.exe...
"%~dp0LecteurMD.exe" --associate
if %errorlevel% equ 0 (
    echo.
    echo Association reussie ! Vos fichiers .md s'ouvriront desormais avec LecteurMD.exe.
) else (
    echo.
    echo Une erreur est survenue lors de l'association.
)
echo.
pause
